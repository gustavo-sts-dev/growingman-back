"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.bookingRepository = exports.BookingRepository = void 0;
const booking_model_1 = require("../models/booking.model");
class BookingRepository {
    async create(data) {
        return await booking_model_1.Booking.create(data);
    }
    async findById(id) {
        return await booking_model_1.Booking.findById(id).populate('serviceId').populate('barberId', 'fullName');
    }
    async update(id, data) {
        return await booking_model_1.Booking.findByIdAndUpdate(id, data, { new: true });
    }
    async findOverlapping(barberId, date, time) {
        const startOfDay = new Date(date);
        startOfDay.setHours(0, 0, 0, 0);
        const endOfDay = new Date(date);
        endOfDay.setHours(23, 59, 59, 999);
        return await booking_model_1.Booking.findOne({
            barberId,
            date: { $gte: startOfDay, $lte: endOfDay },
            time,
            status: { $in: ['pending', 'confirmed'] }
        });
    }
    async findAll(filters = {}, pagination = {}) {
        const query = {};
        if (filters.barberId)
            query.barberId = filters.barberId;
        if (filters.status)
            query.status = filters.status;
        if (filters.date) {
            if (typeof filters.date === 'object' && (filters.date.$gte || filters.date.$lte)) {
                query.date = filters.date;
            }
            else {
                const dateStr = filters.date.toString().split('T')[0];
                const start = new Date(`${dateStr}T00:00:00.000-03:00`);
                const end = new Date(`${dateStr}T23:59:59.999-03:00`);
                query.date = { $gte: start, $lte: end };
            }
        }
        if (filters.createdAtStart) {
            query.createdAt = { $gte: new Date(filters.createdAtStart) };
        }
        if (filters.search) {
            const searchRegex = new RegExp(filters.search, 'i');
            query.$or = [
                { customerName: searchRegex },
                { customerPhone: searchRegex }
            ];
        }
        const findQuery = booking_model_1.Booking.find(query)
            .populate('serviceId', 'name duration price')
            .populate('barberId', 'fullName')
            .sort({ date: -1, time: -1 });
        if (pagination.skip !== undefined)
            findQuery.skip(pagination.skip);
        if (pagination.limit !== undefined)
            findQuery.limit(pagination.limit);
        const [data, total] = await Promise.all([
            findQuery,
            booking_model_1.Booking.countDocuments(query)
        ]);
        return { data, total };
    }
    async count(query = {}) {
        return await booking_model_1.Booking.countDocuments(query);
    }
    async aggregate(pipeline) {
        return await booking_model_1.Booking.aggregate(pipeline);
    }
}
exports.BookingRepository = BookingRepository;
exports.bookingRepository = new BookingRepository();
