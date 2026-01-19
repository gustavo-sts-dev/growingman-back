"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.barberRepository = exports.BarberRepository = void 0;
const mongoose_1 = __importDefault(require("mongoose"));
const barber_model_1 = require("../models/barber.model");
const booking_model_1 = require("../../bookings/models/booking.model");
const timezone_1 = require("../../../shared/utils/timezone");
class BarberRepository {
    async findById(id) {
        const barberRaw = await barber_model_1.Barber.findById(id).select("-password");
        if (!barberRaw)
            return null;
        const barber = barberRaw.toObject();
        const now = (0, timezone_1.getBrazilianNow)();
        const monthStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
        const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
        const todayStart = (0, timezone_1.getBrazilianDayStart)();
        const todayEnd = (0, timezone_1.getBrazilianDayEnd)();
        const stats = await booking_model_1.Booking.aggregate([
            {
                $match: {
                    barberId: mongoose_1.default.Types.ObjectId.createFromHexString(id),
                    date: { $gte: monthStart, $lte: monthEnd },
                },
            },
            {
                $group: {
                    _id: null,
                    monthRevenue: {
                        $sum: {
                            $cond: [{ $eq: ["$status", "completed"] }, "$totalPrice", 0],
                        },
                    },
                    monthBookings: {
                        $sum: {
                            $cond: [
                                { $not: { $in: ["$status", ["cancelled", "no-show"]] } },
                                1,
                                0,
                            ],
                        },
                    },
                    todayBookings: {
                        $sum: {
                            $cond: [
                                {
                                    $and: [
                                        { $gte: ["$date", todayStart] },
                                        { $lte: ["$date", todayEnd] },
                                        { $not: { $in: ["$status", ["cancelled", "no-show"]] } },
                                    ],
                                },
                                1,
                                0,
                            ],
                        },
                    },
                },
            },
        ]);
        const barberStats = stats[0] || {
            monthRevenue: 0,
            monthBookings: 0,
            todayBookings: 0,
        };
        return {
            ...barber,
            balance: barberStats.monthRevenue,
            monthBookings: barberStats.monthBookings,
            todayBookings: barberStats.todayBookings,
        };
    }
    async findAll(filters = {}, pagination = {}) {
        const query = {};
        if (filters.isActive !== undefined)
            query.isActive = filters.isActive;
        if (filters.search) {
            query.$or = [
                { fullName: { $regex: filters.search, $options: "i" } },
                { email: { $regex: filters.search, $options: "i" } },
            ];
        }
        const findQuery = barber_model_1.Barber.find(query)
            .select("-password")
            .sort({ fullName: 1 });
        if (pagination.skip !== undefined)
            findQuery.skip(pagination.skip);
        if (pagination.limit !== undefined)
            findQuery.limit(pagination.limit);
        const [data, total] = await Promise.all([
            findQuery,
            barber_model_1.Barber.countDocuments(query),
        ]);
        return { data, total };
    }
    async findByEmail(email, excludeId) {
        const query = { email };
        if (excludeId)
            query._id = { $ne: excludeId };
        return await barber_model_1.Barber.findOne(query);
    }
    async findByPhone(phone, excludeId) {
        const query = { phone };
        if (excludeId)
            query._id = { $ne: excludeId };
        return await barber_model_1.Barber.findOne(query);
    }
    async create(data) {
        return await barber_model_1.Barber.create(data);
    }
    async update(id, data) {
        return await barber_model_1.Barber.findByIdAndUpdate(id, data, { new: true });
    }
    async delete(id) {
        return await barber_model_1.Barber.findByIdAndDelete(id);
    }
    async count(query = {}) {
        return await barber_model_1.Barber.countDocuments(query);
    }
    async updateLastLogin(id) {
        return await barber_model_1.Barber.findByIdAndUpdate(id, { lastLogin: new Date() });
    }
}
exports.BarberRepository = BarberRepository;
exports.barberRepository = new BarberRepository();
