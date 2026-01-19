"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.bookingService = exports.BookingService = void 0;
const mongoose_1 = __importDefault(require("mongoose"));
const booking_repository_1 = require("../repositories/booking.repository");
const blocked_slot_repository_1 = require("../repositories/blocked-slot.repository");
const service_repository_1 = require("../../services/repositories/service.repository");
const barber_repository_1 = require("../../barbers/repositories/barber.repository");
const AppError_1 = require("../../../shared/errors/AppError");
const timezone_1 = require("../../../shared/utils/timezone");
class BookingService {
    async create(data) {
        const { barberId, serviceId, date, time } = data;
        // Use timezone utility to ensured correct day parsing relative to Brazil
        const bookingDate = (0, timezone_1.parseBrazilianDate)(date.toString());
        // 1. Verify Barber exists & is active
        const barber = await barber_repository_1.barberRepository.findById(barberId);
        if (!barber || !barber.isActive)
            throw new AppError_1.AppError('Barber not found or inactive', 404);
        // 2. Verify Service exists & is active
        const service = await service_repository_1.serviceRepository.findById(serviceId);
        if (!service || !service.isActive)
            throw new AppError_1.AppError('Service not found or inactive', 404);
        // 3. Check for overlapping bookings
        const overlapping = await booking_repository_1.bookingRepository.findOverlapping(barberId, bookingDate, time);
        if (overlapping)
            throw new AppError_1.AppError('Time slot already occupied', 409);
        // 4. Check for blocked slots
        const blockedSlots = await blocked_slot_repository_1.blockedSlotRepository.findByBarberAndDate(barberId, bookingDate);
        const isBlocked = this._isTimeBlocked(time, blockedSlots);
        if (isBlocked)
            throw new AppError_1.AppError('Time slot is blocked', 409);
        // 5. Create Booking
        const bookingData = {
            ...data,
            date: bookingDate,
            totalPrice: service.price, // Use current service price
            status: 'confirmed' // Auto-confirm by default for customer bookings
        };
        return await booking_repository_1.bookingRepository.create(bookingData);
    }
    async getById(id) {
        const booking = await booking_repository_1.bookingRepository.findById(id);
        if (!booking)
            throw new AppError_1.AppError('Booking not found', 404);
        return booking;
    }
    async list(filters, user) {
        const { page, limit, ...queryFilters } = filters;
        // Rule: Barbers only see their own bookings
        if (user && user.role !== 'admin') {
            queryFilters.barberId = user.id;
        }
        const skip = (page - 1) * limit;
        const { data, total } = await booking_repository_1.bookingRepository.findAll(queryFilters, { skip, limit });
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
    async updateStatus(id, status, reason) {
        const booking = await booking_repository_1.bookingRepository.findById(id);
        if (!booking)
            throw new AppError_1.AppError('Booking not found', 404);
        const updateData = { status };
        if (status === 'cancelled') {
            updateData.cancelledAt = new Date();
            updateData.cancelledBy = 'admin'; // Assume admin for API calls
            if (reason)
                updateData.cancellationReason = reason;
        }
        return await booking_repository_1.bookingRepository.update(id, updateData);
    }
    async cancel(id, reason) {
        const booking = await booking_repository_1.bookingRepository.findById(id);
        if (!booking)
            throw new AppError_1.AppError('Booking not found', 404);
        const updateData = {
            status: 'cancelled',
            cancelledAt: new Date(),
            cancelledBy: 'admin',
        };
        if (reason)
            updateData.cancellationReason = reason;
        return await booking_repository_1.bookingRepository.update(id, updateData);
    }
    async checkAvailability(barberId, dateStr, serviceId) {
        // 1. Validate Service & Get Duration
        let serviceDuration = 30; // Default fallback
        if (serviceId) {
            const service = await service_repository_1.serviceRepository.findById(serviceId);
            if (service)
                serviceDuration = service.duration;
        }
        // Parse Date using Brazil timezone utils
        const date = (0, timezone_1.parseBrazilianDate)(dateStr);
        const dayOfWeek = date.getUTCDay(); // Use UTC Day since our date is anchored to UTC (T03:00Z is same day in UTC)
        if (dayOfWeek === 0)
            return { availableSlots: [] }; // Sunday Closed
        // Define working hours
        let startHour = 8;
        let endHour = 20;
        if (dayOfWeek === 6) { // Saturday
            endHour = 18;
        }
        // Helper: Convert time string "HH:MM" to minutes
        const toMinutes = (time) => {
            const [h, m] = time.split(':').map(Number);
            return h * 60 + m;
        };
        // Helper: Convert minutes to "HH:MM"
        const toTimeStr = (mins) => {
            const h = Math.floor(mins / 60);
            const m = mins % 60;
            return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
        };
        // Generate 15-minute slots
        // We only generate start times where the service fits before closing
        const potentialSlots = [];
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
        const { data: bookings } = await booking_repository_1.bookingRepository.findAll({
            barberId,
            date: dateStr,
            limit: 100
        });
        // Map bookings to occupied ranges [start, end)
        const occupiedRanges = bookings
            .filter((b) => b.status !== 'cancelled')
            .map((b) => {
            const start = toMinutes(b.time);
            // If service is missing/deleted, assume default 30 mostly safe, or 60
            const duration = b.serviceId?.duration || 30;
            return { start, end: start + duration };
        });
        // Add Lunch Break (12:00 - 14:00) fixed
        occupiedRanges.push({ start: 12 * 60, end: 14 * 60 });
        // Fetch blocked slots
        const blockedSlots = await blocked_slot_repository_1.blockedSlotRepository.findByBarberAndDate(barberId, date);
        blockedSlots.forEach((block) => {
            occupiedRanges.push({
                start: toMinutes(block.startTime),
                end: toMinutes(block.endTime)
            });
        });
        // Get current time in Brazil
        const now = (0, timezone_1.getBrazilianNow)();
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
            if (isToday && slotStart <= nowMins)
                return false;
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
    _isTimeBlocked(time, blocks) {
        const [h, m] = time.split(':').map(Number);
        const timeMins = h * 60 + m;
        for (const block of blocks) {
            const [startH, startM] = block.startTime.split(':').map(Number);
            const [endH, endM] = block.endTime.split(':').map(Number);
            const startMins = startH * 60 + startM;
            const endMins = endH * 60 + endM;
            if (timeMins >= startMins && timeMins < endMins)
                return true;
        }
        return false;
    }
    async getCustomers(params, user) {
        const { page, limit, search } = params;
        const skip = (page - 1) * limit;
        const matchStage = {};
        // Rule 1: Ordinary barbers can only see customers who have booked with them
        if (user && user.role !== 'admin') {
            matchStage.barberId = mongoose_1.default.Types.ObjectId.createFromHexString(user.id);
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
            }
            else {
                matchStage.$or = searchConditions;
            }
        }
        const aggregationPipeline = [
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
        const result = await booking_repository_1.bookingRepository.aggregate(aggregationPipeline);
        const data = result[0].data || [];
        const total = result[0].totalCount[0]?.count || 0;
        return {
            customers: data.map((c) => ({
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
    _isCustomerActive(lastBookingDate) {
        const ninetyDaysAgo = new Date();
        ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
        return new Date(lastBookingDate) >= ninetyDaysAgo;
    }
}
exports.BookingService = BookingService;
exports.bookingService = new BookingService();
