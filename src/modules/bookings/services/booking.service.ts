import mongoose from "mongoose";
import { bookingRepository } from "../repositories/booking.repository";
import { blockedSlotRepository } from "../repositories/blocked-slot.repository";
import { serviceRepository } from "../../services/repositories/service.repository";
import { barberRepository } from "../../barbers/repositories/barber.repository";
import { AppError } from "../../../shared/errors/AppError";
import {
  getBrazilianNow,
  parseBrazilianDate,
} from "../../../shared/utils/timezone";
import { Booking } from "../models/booking.model";
import { googleCalendarService } from "../../../shared/services/google-calendar.service";
import { Barber } from "../../barbers/models/barber.model";

export class BookingService {
  // Configuração: quantos dias no futuro o cliente pode agendar
  private readonly MAX_DAYS_AHEAD = 7;

  async create(data: any) {
    const { barberId, serviceId, date, time } = data;
    const bookingDate = parseBrazilianDate(date.toString());

    // Validar se a data não está muito longe no futuro
    const today = getBrazilianNow();
    today.setHours(0, 0, 0, 0);

    const maxDate = new Date(today);
    maxDate.setDate(maxDate.getDate() + this.MAX_DAYS_AHEAD);

    if (bookingDate > maxDate) {
      throw new AppError(
        `Agendamentos só podem ser feitos com até ${this.MAX_DAYS_AHEAD} dias de antecedência`,
        400
      );
    }

    const [barber, service] = await Promise.all([
      barberRepository.findById(barberId),
      serviceRepository.findById(serviceId),
    ]);

    if (!barber || !barber.isActive)
      throw new AppError("Barber not found or inactive", 404);

    if (!service || !service.isActive)
      throw new AppError("Service not found or inactive", 404);

    const [overlapping, blockedSlots] = await Promise.all([
      bookingRepository.findOverlapping(barberId, bookingDate, time),
      blockedSlotRepository.findByBarberAndDate(barberId, bookingDate),
    ]);

    if (overlapping) throw new AppError("Time slot already occupied", 409);

    const isBlocked = this._isTimeBlocked(time, blockedSlots);
    if (isBlocked) throw new AppError("Time slot is blocked", 409);

    const bookingData = {
      ...data,
      date: bookingDate,
      totalPrice: service.price,
      status: "confirmed",
    };

    const booking = await bookingRepository.create(bookingData);

    this._createGoogleCalendarEvent(booking, barber, service).catch(error => {
      console.error('Failed to create Google Calendar event:', error);
    });

    return booking;
  }

  /**
   * Cria evento no Google Calendar do barbeiro
   */
  private async _createGoogleCalendarEvent(booking: any, barber: any, service: any): Promise<void> {
    try {
      // Buscar credenciais do Google Calendar do barbeiro
      const barberWithTokens = await Barber.findById(barber._id)
        .select('+googleAccessToken +googleRefreshToken googleCalendarId');

      if (!barberWithTokens?.googleAccessToken || !barberWithTokens?.googleRefreshToken) {
        console.log(`Barber ${barber.fullName} has not connected Google Calendar`);
        return;
      }

      // Calcular data/hora de início e fim
      const [hours, minutes] = booking.time.split(':').map(Number);
      const startDateTime = new Date(booking.date);
      startDateTime.setHours(hours, minutes, 0, 0);

      const endDateTime = new Date(startDateTime);
      endDateTime.setMinutes(endDateTime.getMinutes() + (service.duration || 30));

      // Criar evento
      const eventId = await googleCalendarService.createEvent(
        barberWithTokens.googleAccessToken,
        barberWithTokens.googleRefreshToken,
        barberWithTokens.googleCalendarId || 'primary',
        {
          summary: `Agendamento: ${booking.customerName}`,
          description: `Cliente: ${booking.customerName}\nTelefone: ${booking.customerPhone}\nServiço: ${service.name}\nValor: R$ ${service.price.toFixed(2)}${booking.notes ? `\n\nObservações: ${booking.notes}` : ''}`,
          startDateTime,
          endDateTime,
          attendees: [] // Pode adicionar email do cliente se tiver
        }
      );

      // Salvar ID do evento no booking
      if (eventId) {
        await Booking.findByIdAndUpdate(booking._id, { googleCalendarEventId: eventId });
        console.log(`Google Calendar event created for booking ${booking._id}`);
      }
    } catch (error) {
      console.error('Error creating Google Calendar event:', error);
      // Não lança erro para não quebrar o fluxo
    }
  }

  async getById(id: string) {
    const booking = await bookingRepository.findById(id);
    if (!booking) throw new AppError("Booking not found", 404);
    return booking;
  }

  async list(filters: any, user?: any) {
    const { page, limit, ...queryFilters } = filters;
    if (user && user.role !== "admin") {
      queryFilters.barberId = user.id;
    }
    const skip = (page - 1) * limit;
    const { data, total } = await bookingRepository.findAll(queryFilters, {
      skip,
      limit,
    });

    return {
      bookings: data,
      pagination: {
        current: page,
        pages: Math.ceil(total / limit),
        total,
        limit,
      },
    };
  }

  async updateStatus(id: string, status: string, reason?: string) {
    const booking = await Booking.findById(id).select("_id");
    if (!booking) throw new AppError("Booking not found", 404);

    const updateData: any = { status };
    if (status === "cancelled") {
      updateData.cancelledAt = new Date();
      updateData.cancelledBy = "admin";
      if (reason) updateData.cancellationReason = reason;
    }

    return await Booking.findByIdAndUpdate(id, updateData, {
      new: true,
    }).lean();
  }

  async cancel(id: string, reason?: string) {
    const booking = await Booking.findById(id).populate('barberId');
    if (!booking) throw new AppError("Booking not found", 404);

    const updateData: any = {
      status: "cancelled",
      cancelledAt: new Date(),
      cancelledBy: "admin",
    };
    if (reason) updateData.cancellationReason = reason;

    const result = await Booking.findByIdAndUpdate(id, updateData, {
      new: true,
    }).lean();

    // Deletar evento do Google Calendar (assíncrono)
    if (booking.googleCalendarEventId) {
      this._deleteGoogleCalendarEvent(booking).catch(error => {
        console.error('Failed to delete Google Calendar event:', error);
      });
    }

    return result;
  }

  /**
   * Deleta evento do Google Calendar
   */
  private async _deleteGoogleCalendarEvent(booking: any): Promise<void> {
    try {
      const barberWithTokens = await Barber.findById(booking.barberId)
        .select('+googleAccessToken +googleRefreshToken googleCalendarId');

      if (!barberWithTokens?.googleAccessToken || !barberWithTokens?.googleRefreshToken) {
        return;
      }

      if (booking.googleCalendarEventId) {
        await googleCalendarService.deleteEvent(
          barberWithTokens.googleAccessToken,
          barberWithTokens.googleRefreshToken,
          barberWithTokens.googleCalendarId || 'primary',
          booking.googleCalendarEventId
        );
        console.log(`Google Calendar event deleted for booking ${booking._id}`);
      }
    } catch (error) {
      console.error('Error deleting Google Calendar event:', error);
    }
  }

  async checkAvailability(
    barberId: string,
    dateStr: string,
    serviceId?: string,
  ) {
    const date = parseBrazilianDate(dateStr);
    const dayOfWeek = date.getDay();

    console.log('[DEBUG] checkAvailability:', {
      dateStr,
      date: date.toISOString(),
      dayOfWeek,
      barberId,
      serviceId
    });

    if (dayOfWeek === 0) return { availableSlots: [] };

    // PERFORMANCE: Busca paralela de Serviço, Bloqueios e Agendamentos
    const [service, blockedSlots, bookings] = await Promise.all([
      serviceId ? serviceRepository.findById(serviceId) : Promise.resolve(null),
      blockedSlotRepository.findByBarberAndDate(barberId, date),
      // PERFORMANCE: Busca otimizada apenas com os campos necessários
      Booking.find({
        barberId,
        date: {
          $gte: date,
          $lte: new Date(new Date(date).setHours(23, 59, 59, 999)),
        },
        status: { $nin: ["cancelled", "no-show"] },
      })
        .select("time serviceId")
        .populate("serviceId", "duration")
        .lean(),
    ]);

    console.log('[DEBUG] Data loaded:', {
      serviceDuration: service?.duration,
      blockedSlotsCount: blockedSlots.length,
      bookingsCount: bookings.length,
      bookings: bookings.map((b: any) => ({ time: b.time, duration: b.serviceId?.duration }))
    });

    const serviceDuration = service?.duration || 30;
    let startHour = 8;
    let endHour = dayOfWeek === 6 ? 18 : 20;

    const toMinutes = (time: string) => {
      const [h, m] = time.split(":").map(Number);
      return h * 60 + m;
    };

    const potentialSlots: string[] = [];
    const closingTimeMins = endHour * 60;

    for (let h = startHour; h < endHour; h++) {
      for (let m = 0; m < 60; m += 15) {
        const startTimeMins = h * 60 + m;
        if (startTimeMins + serviceDuration <= closingTimeMins) {
          potentialSlots.push(
            `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}`,
          );
        }
      }
    }

    console.log('[DEBUG] Potential slots:', potentialSlots.length);

    const occupiedRanges = bookings.map((b: any) => {
      const start = toMinutes(b.time);
      const duration = b.serviceId?.duration || 30;
      return { start, end: start + duration };
    });

    // REMOVIDO: Horário de almoço fixo que estava bloqueando todos os horários
    // Se necessário, adicione slots bloqueados específicos usando a funcionalidade de blocked-slots

    blockedSlots.forEach((block: any) => {
      occupiedRanges.push({
        start: toMinutes(block.startTime),
        end: toMinutes(block.endTime),
      });
    });

    console.log('[DEBUG] Occupied ranges:', occupiedRanges);

    const now = getBrazilianNow();
    const isToday = now.toISOString().split("T")[0] === dateStr;
    const nowMins = now.getHours() * 60 + now.getMinutes();

    console.log('[DEBUG] Time check:', {
      now: now.toISOString(),
      isToday,
      nowMins,
      dateStr
    });

    const available = potentialSlots.filter((time) => {
      const slotStart = toMinutes(time);
      const slotEnd = slotStart + serviceDuration;

      // Verificar se já passou (apenas para hoje)
      if (isToday && slotStart <= nowMins) {
        return false;
      }

      // Verificar se está ocupado
      const isOccupied = occupiedRanges.some(
        (range) => slotStart < range.end && slotEnd > range.start,
      );

      return !isOccupied;
    });

    console.log('[DEBUG] Available slots:', available.length, available.slice(0, 5));

    if (available.length === 0) {
      console.log('[DEBUG] No slots available because:');
      if (isToday) {
        console.log(`  - Current time: ${Math.floor(nowMins / 60)}:${(nowMins % 60).toString().padStart(2, '0')} (${nowMins} mins)`);
        console.log(`  - Slots before current time are filtered out`);
      }
      console.log(`  - ${bookings.length} bookings today`);
      console.log(`  - ${blockedSlots.length} blocked slots`);
      console.log(`  - Total occupied ranges: ${occupiedRanges.length}`);
    }

    return { availableSlots: available };
  }

  private _isTimeBlocked(time: string, blocks: any[]): boolean {
    const [h, m] = time.split(":").map(Number);
    const timeMins = h * 60 + m;
    return blocks.some((block) => {
      const startMins = this._toMinutes(block.startTime);
      const endMins = this._toMinutes(block.endTime);
      return timeMins >= startMins && timeMins < endMins;
    });
  }

  private _toMinutes(time: string) {
    const [h, m] = time.split(":").map(Number);
    return h * 60 + m;
  }

  async getCustomers(
    params: { page: number; limit: number; search?: string; barberId?: string },
    user?: any,
  ) {
    console.log(params)
    const { page, limit, search, barberId } = params;
    const skip = (page - 1) * limit;
    const matchStage: any = {};

    // 🔧 CORREÇÃO: Validar e converter barberId ANTES de usar
    let barberObjectId: mongoose.Types.ObjectId | null = null;

    // Se não for admin, força filtrar pelo próprio ID
    if (user && user.role !== "admin") {
      barberObjectId = new (mongoose.Types.ObjectId as any)(user.id);
    }
    // Se for admin e tiver passado um barberId, filtra por ele
    else if (barberId && mongoose.isValidObjectId(barberId)) {
      barberObjectId = new (mongoose.Types.ObjectId as any)(barberId);
    }

    // Se tiver barberObjectId válido, adiciona ao match
    if (barberObjectId) {
      matchStage.barberId = barberObjectId;
    }

    if (search) {
      const regex = new RegExp(search, "i");
      matchStage.$or = [{ customerName: regex }, { customerPhone: regex }];
    }

    const result = await Booking.aggregate([
      { $match: matchStage },
      { $sort: { date: -1 } },
      {
        $group: {
          _id: "$customerPhone",
          name: { $first: "$customerName" },
          phone: { $first: "$customerPhone" },
          totalBookings: { $sum: 1 },
          lastBooking: { $first: "$date" },
          totalSpent: {
            $sum: {
              $cond: [{ $eq: ["$status", "completed"] }, "$totalPrice", 0],
            },
          },
        },
      },
      { $sort: { name: 1 } },
      {
        $facet: {
          data: [{ $skip: skip }, { $limit: limit }],
          totalCount: [{ $count: "count" }],
        },
      },
    ]);

    const data = result[0].data || [];
    const total = result[0].totalCount[0]?.count || 0;

    return {
      customers: data.map((c: any) => ({
        ...c,
        status: this._isCustomerActive(c.lastBooking) ? "active" : "inactive",
      })),
      pagination: {
        current: page,
        pages: Math.ceil(total / limit),
        total,
        limit,
      },
    };
  }

  private _isCustomerActive(lastBookingDate: Date): boolean {
    const ninetyDaysAgo = new Date();
    ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
    return new Date(lastBookingDate) >= ninetyDaysAgo;
  }
}

export const bookingService = new BookingService();
