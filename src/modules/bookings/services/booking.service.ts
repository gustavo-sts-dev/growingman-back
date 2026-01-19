import mongoose from 'mongoose';
import { bookingRepository } from '../repositories/booking.repository';
import { blockedSlotRepository } from '../repositories/blocked-slot.repository';
import { serviceRepository } from '../../services/repositories/service.repository';
import { barberRepository } from '../../barbers/repositories/barber.repository';
import { AppError } from '../../../shared/errors/AppError';
import { barberIdParamSchema } from '@/modules/barbers/schemas/barber.schema';
import { getBrazilianNow, parseBrazilianDate } from '../../../shared/utils/timezone';

export class BookingService {
  async create(data: any) {
    const { barberId, serviceId, date, time } = data;
    // Use timezone utility to ensured correct day parsing relative to Brazil
    const bookingDate = parseBrazilianDate(date.toString());

    // 1. Verify Barber exists & is active
    const barber = await barberRepository.findById(barberId);
    if (!barber || !barber.isActive) throw new AppError('Barber not found or inactive', 404);

    // 2. Verify Service exists & is active
    const service = await serviceRepository.findById(serviceId);
    if (!service || !service.isActive) throw new AppError('Service not found or inactive', 404);

    // 3. Check for overlapping bookings
    const overlapping = await bookingRepository.findOverlapping(barberId, bookingDate, time);
    if (overlapping) throw new AppError('Time slot already occupied', 409);

    // 4. Check for blocked slots
    const blockedSlots = await blockedSlotRepository.findByBarberAndDate(barberId, bookingDate);
    const isBlocked = this._isTimeBlocked(time, blockedSlots);
    if (isBlocked) throw new AppError('Time slot is blocked', 409);

    // 5. Create Booking
    const bookingData = {
      ...data,
      date: bookingDate,
      totalPrice: service.price, // Use current service price
      status: 'confirmed' // Auto-confirm by default for customer bookings
    };

    return await bookingRepository.create(bookingData);
  }

  async getById(id: string) {
    const booking = await bookingRepository.findById(id);
    if (!booking) throw new AppError('Booking not found', 404);
    return booking;
  }

  async list(filters: any, user?: any) {
    const { page, limit, ...queryFilters } = filters;

    // Rule: Barbers only see their own bookings
    if (user && user.role !== 'admin') {
      queryFilters.barberId = user.id;
    }

    const skip = (page - 1) * limit;
    const { data, total } = await bookingRepository.findAll(queryFilters, { skip, limit });

    return {
      bookings: data,
      pagination: {
        current: page,
        pages: Math.ceil(total / limit),
        total,
        limit
      }
    };
  }

  async updateStatus(id: string, status: string, reason?: string) {
    const booking = await bookingRepository.findById(id);
    if (!booking) throw new AppError('Booking not found', 404);

    const updateData: any = { status };
    if (status === 'cancelled') {
      updateData.cancelledAt = new Date();
      updateData.cancelledBy = 'admin'; // Assume admin for API calls
      if (reason) updateData.cancellationReason = reason;
    }

    return await bookingRepository.update(id, updateData);
  }

  async cancel(id: string, reason?: string) {
    const booking = await bookingRepository.findById(id);
    if (!booking) throw new AppError('Booking not found', 404);

    const updateData: any = {
      status: 'cancelled',
      cancelledAt: new Date(),
      cancelledBy: 'admin',
    };
    if (reason) updateData.cancellationReason = reason;

    return await bookingRepository.update(id, updateData);
  }



  async checkAvailability(barberId: string, dateStr: string, serviceId?: string) {
    // 1. Validate Service & Get Duration
    let serviceDuration = 30; // Default fallback
    if (serviceId) {
      const service = await serviceRepository.findById(serviceId);
      if (service) serviceDuration = service.duration;
    }

    // Parse Date using Brazil timezone utils
    const date = parseBrazilianDate(dateStr);
    const dayOfWeek = date.getUTCDay(); // Use UTC Day since our date is anchored to UTC (T03:00Z is same day in UTC)

    if (dayOfWeek === 0) return { availableSlots: [] }; // Sunday Closed

    // Define working hours
    let startHour = 8;
    let endHour = 20;

    if (dayOfWeek === 6) { // Saturday
      endHour = 18;
    }

    // Helper: Convert time string "HH:MM" to minutes
    const toMinutes = (time: string) => {
      const [h, m] = time.split(':').map(Number);
      return h * 60 + m;
    };

    // Helper: Convert minutes to "HH:MM"
    const toTimeStr = (mins: number) => {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
    };

    // Generate 15-minute slots
    // We only generate start times where the service fits before closing
    const potentialSlots: string[] = [];
    const closingTimeMins = endHour * 60;

    for (let h = startHour; h < endHour; h++) {
      for (let m = 0; m < 60; m += 15) {
        const timeStr = `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
        const startTimeMins = h * 60 + m;
        const endTimeMins = startTimeMins + serviceDuration;

        // Check if service finishes before closing
        if (endTimeMins <= closingTimeMins) {
          potentialSlots.push(timeStr);
        }
      }
    }

    // Fetch existing bookings with populated service
    const { data: bookings } = await bookingRepository.findAll({
      barberId,
      date: dateStr,
      limit: 100
    });

    // Map bookings to occupied ranges [start, end)
    const occupiedRanges: { start: number, end: number }[] = bookings
      .filter((b: any) => b.status !== 'cancelled')
      .map((b: any) => {
        const start = toMinutes(b.time);
        // If service is missing/deleted, assume default 30 mostly safe, or 60
        const duration = b.serviceId?.duration || 30;
        return { start, end: start + duration };
      });

    // Add Lunch Break (12:00 - 14:00) fixed
    occupiedRanges.push({ start: 12 * 60, end: 14 * 60 });

    // Fetch blocked slots
    const blockedSlots = await blockedSlotRepository.findByBarberAndDate(barberId, date);
    blockedSlots.forEach((block: any) => {
      occupiedRanges.push({
        start: toMinutes(block.startTime),
        end: toMinutes(block.endTime)
      });
    });

    // Get current time in Brazil
    const now = getBrazilianNow();
    const [year, month, day] = dateStr.split('-').map(Number);
    const isToday = now.getDate() === day && now.getMonth() === (month - 1) && now.getFullYear() === year;
    const nowMins = now.getHours() * 60 + now.getMinutes();

    // Filter Slots
    const available = potentialSlots.filter(time => {
      const slotStart = toMinutes(time);
      const slotEnd = slotStart + serviceDuration;

      // 1. Check for past time (if today)
      // Logic: If slot starts exactly now or before, it's gone for booking logic
      // (Or maybe allow instant booking? Let's be strict: must start in future)
      if (isToday && slotStart <= nowMins) return false;

      // 2. Check Overlaps
      // Overlap condition: Not (EndA <= StartB or StartA >= EndB)
      // i.e., Overlap if (StartA < EndB) and (EndA > StartB)
      for (const range of occupiedRanges) {
        if (slotStart < range.end && slotEnd > range.start) {
          return false;
        }
      }

      return true;
    });

    return { availableSlots: available };
  }


  private _isTimeBlocked(time: string, blocks: any[]): boolean {
    const [h, m] = time.split(':').map(Number);
    const timeMins = h * 60 + m;

    for (const block of blocks) {
      const [startH, startM] = block.startTime.split(':').map(Number);
      const [endH, endM] = block.endTime.split(':').map(Number);
      const startMins = startH * 60 + startM;
      const endMins = endH * 60 + endM;

      if (timeMins >= startMins && timeMins < endMins) return true;
    }
    return false;
  }

  async getCustomers(params: { page: number; limit: number; search?: string }, user?: any) {
    const { page, limit, search } = params;
    const skip = (page - 1) * limit;

    const matchStage: any = {};

    // Rule 1: Ordinary barbers can only see customers who have booked with them
    if (user && user.role !== 'admin') {
      matchStage.barberId = mongoose.Types.ObjectId.createFromHexString(user.id);
    }

    if (search) {
      const regex = new RegExp(search, 'i');
      const searchConditions = [
        { customerName: regex },
        { customerPhone: regex }
      ];

      if (matchStage.$or) {
        matchStage.$and = [
          { $or: matchStage.$or },
          { $or: searchConditions }
        ];
        delete matchStage.$or;
      } else {
        matchStage.$or = searchConditions;
      }
    }

    const aggregationPipeline: any[] = [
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
              $cond: [{ $eq: ["$status", "completed"] }, "$totalPrice", 0]
            }
          }
        }
      },
      { $sort: { totalSpent: -1 } },
      {
        $facet: {
          data: [{ $skip: skip }, { $limit: limit }],
          totalCount: [{ $count: "count" }]
        }
      }
    ];

    const result = await bookingRepository.aggregate(aggregationPipeline);
    const data = result[0].data || [];
    const total = result[0].totalCount[0]?.count || 0;

    return {
      customers: data.map((c: any) => ({
        name: c.name,
        phone: c.phone,
        totalBookings: c.totalBookings,
        lastBooking: c.lastBooking,
        totalSpent: c.totalSpent,
        status: this._isCustomerActive(c.lastBooking) ? 'active' : 'inactive'
      })),
      pagination: {
        current: page,
        pages: Math.ceil(total / limit),
        total,
        limit
      }
    };
  }

  private _isCustomerActive(lastBookingDate: Date): boolean {
    const ninetyDaysAgo = new Date();
    ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
    return new Date(lastBookingDate) >= ninetyDaysAgo;
  }
}

export const bookingService = new BookingService();
