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

export class BookingService {
  async create(data: any) {
    const { barberId, serviceId, date, time } = data;
    const bookingDate = parseBrazilianDate(date.toString());

    const barber = await barberRepository.findById(barberId);
    if (!barber || !barber.isActive)
      throw new AppError("Barber not found or inactive", 404);

    const service = await serviceRepository.findById(serviceId);
    if (!service || !service.isActive)
      throw new AppError("Service not found or inactive", 404);

    const overlapping = await bookingRepository.findOverlapping(
      barberId,
      bookingDate,
      time,
    );
    if (overlapping) throw new AppError("Time slot already occupied", 409);

    const blockedSlots = await blockedSlotRepository.findByBarberAndDate(
      barberId,
      bookingDate,
    );
    const isBlocked = this._isTimeBlocked(time, blockedSlots);
    if (isBlocked) throw new AppError("Time slot is blocked", 409);

    const bookingData = {
      ...data,
      date: bookingDate,
      totalPrice: service.price,
      status: "confirmed",
    };

    return await bookingRepository.create(bookingData);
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
    const booking = await Booking.findById(id); // Uso direto do model para evitar populates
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
    const updateData: any = {
      status: "cancelled",
      cancelledAt: new Date(),
      cancelledBy: "admin",
    };
    if (reason) updateData.cancellationReason = reason;

    const result = await Booking.findByIdAndUpdate(id, updateData, {
      new: true,
    }).lean();
    if (!result) throw new AppError("Booking not found", 404);
    return result;
  }

  async checkAvailability(
    barberId: string,
    dateStr: string,
    serviceId?: string,
  ) {
    const date = parseBrazilianDate(dateStr);
    const dayOfWeek = date.getUTCDay();
    if (dayOfWeek === 0) return { availableSlots: [] };

    // PERFORMANCE: Busca paralela de Serviço, Bloqueios e Agendamentos
    const [service, blockedSlots, bookings] = await Promise.all([
      serviceId ? serviceRepository.findById(serviceId) : Promise.resolve(null),
      blockedSlotRepository.findByBarberAndDate(barberId, date),
      // PERFORMANCE: Busca otimizada apenas com os campos necessários para o cálculo
      Booking.find({
        barberId,
        date: {
          $gte: date,
          $lte: new Date(new Date(date).setHours(23, 59, 59, 999)),
        },
        status: { $ne: "cancelled" },
      })
        .select("time serviceId")
        .populate("serviceId", "duration")
        .lean(),
    ]);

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

    const occupiedRanges = bookings.map((b: any) => {
      const start = toMinutes(b.time);
      const duration = b.serviceId?.duration || 30;
      return { start, end: start + duration };
    });

    occupiedRanges.push({ start: 12 * 60, end: 14 * 60 }); // Almoço

    blockedSlots.forEach((block: any) => {
      occupiedRanges.push({
        start: toMinutes(block.startTime),
        end: toMinutes(block.endTime),
      });
    });

    const now = getBrazilianNow();
    const isToday = now.toISOString().split("T")[0] === dateStr;
    const nowMins = now.getHours() * 60 + now.getMinutes();

    const available = potentialSlots.filter((time) => {
      const slotStart = toMinutes(time);
      const slotEnd = slotStart + serviceDuration;
      if (isToday && slotStart <= nowMins) return false;
      return !occupiedRanges.some(
        (range) => slotStart < range.end && slotEnd > range.start,
      );
    });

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
    const { page, limit, search, barberId } = params;
    const skip = (page - 1) * limit;
    const matchStage: any = {};

    // Se não for admin, força filtrar pelo próprio ID
    if (user && user.role !== "admin") {
      matchStage.barberId = new mongoose.Types.ObjectId(user.id);
    }
    // Se for admin e tiver passado um barberId, filtra por ele
    else if (barberId) {
      matchStage.barberId = new mongoose.Types.ObjectId(barberId);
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
