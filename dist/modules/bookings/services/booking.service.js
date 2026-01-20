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
        const bookingDate = (0, timezone_1.parseBrazilianDate)(date.toString());
        const barber = await barber_repository_1.barberRepository.findById(barberId);
        if (!barber || !barber.isActive)
            throw new AppError_1.AppError('Barber not found or inactive', 404);
        const service = await service_repository_1.serviceRepository.findById(serviceId);
        if (!service || !service.isActive)
            throw new AppError_1.AppError('Service not found or inactive', 404);
        const overlapping = await booking_repository_1.bookingRepository.findOverlapping(barberId, bookingDate, time);
        if (overlapping)
            throw new AppError_1.AppError('Time slot already occupied', 409);
        const blockedSlots = await blocked_slot_repository_1.blockedSlotRepository.findByBarberAndDate(barberId, bookingDate);
        const isBlocked = this._isTimeBlocked(time, blockedSlots);
        if (isBlocked)
            throw new AppError_1.AppError('Time slot is blocked', 409);
        const bookingData = {
            ...data,
            date: bookingDate,
            totalPrice: service.price,
            status: 'confirmed'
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
            updateData.cancelledBy = 'admin';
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
        let serviceDuration = 30;
        if (serviceId) {
            const service = await service_repository_1.serviceRepository.findById(serviceId);
            if (service)
                serviceDuration = service.duration;
        }
        const date = (0, timezone_1.parseBrazilianDate)(dateStr);
        const dayOfWeek = date.getUTCDay();
        if (dayOfWeek === 0)
            return { availableSlots: [] };
        let startHour = 8;
        let endHour = 20;
        if (dayOfWeek === 6) {
            endHour = 18;
        }
        const toMinutes = (time) => {
            const [h, m] = time.split(':').map(Number);
            return h * 60 + m;
        };
        const toTimeStr = (mins) => {
            const h = Math.floor(mins / 60);
            const m = mins % 60;
            return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
        };
        const potentialSlots = [];
        const closingTimeMins = endHour * 60;
        for (let h = startHour; h < endHour; h++) {
            for (let m = 0; m < 60; m += 15) {
                const timeStr = `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
                const startTimeMins = h * 60 + m;
                const endTimeMins = startTimeMins + serviceDuration;
                if (endTimeMins <= closingTimeMins) {
                    potentialSlots.push(timeStr);
                }
            }
        }
        const { data: bookings } = await booking_repository_1.bookingRepository.findAll({
            barberId,
            date: dateStr,
            limit: 100
        });
        const occupiedRanges = bookings
            .filter((b) => b.status !== 'cancelled')
            .map((b) => {
            const start = toMinutes(b.time);
            const duration = b.serviceId?.duration || 30;
            return { start, end: start + duration };
        });
        occupiedRanges.push({ start: 12 * 60, end: 14 * 60 });
        const blockedSlots = await blocked_slot_repository_1.blockedSlotRepository.findByBarberAndDate(barberId, date);
        blockedSlots.forEach((block) => {
            occupiedRanges.push({
                start: toMinutes(block.startTime),
                end: toMinutes(block.endTime)
            });
        });
        const now = (0, timezone_1.getBrazilianNow)();
        const [year, month, day] = dateStr.split('-').map(Number);
        const isToday = now.getDate() === day && now.getMonth() === (month - 1) && now.getFullYear() === year;
        const nowMins = now.getHours() * 60 + now.getMinutes();
        const available = potentialSlots.filter(time => {
            const slotStart = toMinutes(time);
            const slotEnd = slotStart + serviceDuration;
            if (isToday && slotStart <= nowMins)
                return false;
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
        if (user && user.role !== 'admin') {
            matchStage.barberId = new mongoose_1.default.Types.ObjectId(user.id);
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
