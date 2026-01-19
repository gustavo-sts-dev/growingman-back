"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.barberService = exports.BarberService = void 0;
const barber_repository_1 = require("../repositories/barber.repository");
const AppError_1 = require("../../../shared/errors/AppError");
const booking_repository_1 = require("../../bookings/repositories/booking.repository");
class BarberService {
    async list(filters) {
        const { page, limit, ...queryFilters } = filters;
        const skip = (page - 1) * limit;
        const { data, total } = await barber_repository_1.barberRepository.findAll(queryFilters, { skip, limit });
        return {
            barbers: data.map(b => b.toSafeObject()),
            pagination: {
                current: page,
                pages: Math.ceil(total / limit),
                total,
                limit
            }
        };
    }
    async getById(barberId) {
        const barber = await barber_repository_1.barberRepository.findById(barberId);
        if (!barber)
            throw new AppError_1.AppError('Barber not found', 404);
        return barber;
    }
    async getStats(barberId) {
        const barber = await barber_repository_1.barberRepository.findById(barberId);
        if (!barber)
            throw new AppError_1.AppError('Barber not found', 404);
        // Get current year for stats
        const currentYearStart = new Date(new Date().getFullYear(), 0, 1);
        // Total bookings
        const totalBookings = await booking_repository_1.bookingRepository.count({
            barberId,
            date: { $gte: currentYearStart }
        });
        // Completed bookings
        const completedBookings = await booking_repository_1.bookingRepository.count({
            barberId,
            status: 'completed',
            date: { $gte: currentYearStart }
        });
        // Paid bookings
        const paidBookings = await booking_repository_1.bookingRepository.count({
            barberId,
            status: 'completed',
            paymentStatus: 'paid',
            date: { $gte: currentYearStart }
        });
        // Total revenue
        const revenueResult = await booking_repository_1.bookingRepository.aggregate([
            {
                $match: {
                    barberId: barber._id,
                    status: 'completed',
                    paymentStatus: 'paid',
                    date: { $gte: currentYearStart }
                }
            },
            { $group: { _id: null, total: { $sum: '$totalPrice' } } }
        ]);
        const totalRevenue = revenueResult[0]?.total || 0;
        const commissionRate = barber.commissionPercentage / 100;
        const adminEarnings = totalRevenue * commissionRate;
        const barberEarnings = totalRevenue - adminEarnings;
        return {
            totalBookings,
            completedBookings,
            paidBookings,
            totalRevenue,
            barberEarnings,
            adminEarnings,
            commissionPercentage: barber.commissionPercentage
        };
    }
    async create(data) {
        // Check email
        if (data.email) {
            const existingEmail = await barber_repository_1.barberRepository.findByEmail(data.email);
            if (existingEmail)
                throw new AppError_1.AppError('Email already in use', 409);
        }
        // Check phone
        if (data.phone) {
            const existingPhone = await barber_repository_1.barberRepository.findByPhone(data.phone);
            if (existingPhone)
                throw new AppError_1.AppError('Phone already in use', 409);
        }
        // Check limit (optional, env based)
        // const canAdd = await this.checkLimit();
        // if (!canAdd) throw new AppError('Barber limit reached', 403);
        const barber = await barber_repository_1.barberRepository.create(data);
        return barber.toSafeObject();
    }
    async update(id, data, currentUserId) {
        const barber = await barber_repository_1.barberRepository.findById(id);
        if (!barber)
            throw new AppError_1.AppError('Barber not found', 404);
        // Self deactivation check
        if (currentUserId && id === currentUserId && data.isActive === false) {
            throw new AppError_1.AppError('Cannot deactivate your own account', 400);
        }
        // Check email duplication
        if (data.email) {
            const existingEmail = await barber_repository_1.barberRepository.findByEmail(data.email, id);
            if (existingEmail)
                throw new AppError_1.AppError('Email already in use', 409);
        }
        // Check phone duplication
        if (data.phone) {
            const existingPhone = await barber_repository_1.barberRepository.findByPhone(data.phone, id);
            if (existingPhone)
                throw new AppError_1.AppError('Phone already in use', 409);
        }
        const updatedBarber = await barber_repository_1.barberRepository.update(id, data);
        return updatedBarber?.toSafeObject();
    }
    async delete(id, currentUserId) {
        if (currentUserId && id === currentUserId) {
            throw new AppError_1.AppError('Cannot delete your own account', 400);
        }
        const barber = await barber_repository_1.barberRepository.findById(id);
        if (!barber)
            throw new AppError_1.AppError('Barber not found', 404);
        // Check active bookings (need BookRepository, placeholder)
        // const hasBookings = await bookRepository.countActiveByBarberId(id);
        // if (hasBookings > 0) throw new AppError('Cannot delete barber with active bookings', 400);
        await barber_repository_1.barberRepository.delete(id);
    }
}
exports.BarberService = BarberService;
exports.barberService = new BarberService();
