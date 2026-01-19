import { barberRepository } from '../repositories/barber.repository';
import { IBarber } from '../models/barber.model';
import { AppError } from '../../../shared/errors/AppError';
import { bookingRepository } from '../../bookings/repositories/booking.repository';

interface getBarberFullData extends IBarber {
  balance: number
}

export class BarberService {
  async list(filters: any) {
    const { page, limit, ...queryFilters } = filters;
    const skip = (page - 1) * limit;

    const { data, total } = await barberRepository.findAll(queryFilters, { skip, limit });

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

  async getById(barberId: string) {
    const barber = await barberRepository.findById(barberId);

    if (!barber) throw new AppError('Barber not found', 404);
    return barber;
  }

  async getStats(barberId: string) {
    const barber = await barberRepository.findById(barberId);
    if (!barber) throw new AppError('Barber not found', 404);

    // Get current year for stats
    const currentYearStart = new Date(new Date().getFullYear(), 0, 1);

    // Total bookings
    const totalBookings = await bookingRepository.count({
      barberId,
      date: { $gte: currentYearStart }
    });

    // Completed bookings
    const completedBookings = await bookingRepository.count({
      barberId,
      status: 'completed',
      date: { $gte: currentYearStart }
    });

    // Paid bookings
    const paidBookings = await bookingRepository.count({
      barberId,
      status: 'completed',
      paymentStatus: 'paid',
      date: { $gte: currentYearStart }
    });

    // Total revenue
    const revenueResult = await bookingRepository.aggregate([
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

  async create(data: Partial<IBarber>) {
    // Check email
    if (data.email) {
      const existingEmail = await barberRepository.findByEmail(data.email);
      if (existingEmail) throw new AppError('Email already in use', 409);
    }

    // Check phone
    if (data.phone) {
      const existingPhone = await barberRepository.findByPhone(data.phone);
      if (existingPhone) throw new AppError('Phone already in use', 409);
    }

    // Check limit (optional, env based)
    // const canAdd = await this.checkLimit();
    // if (!canAdd) throw new AppError('Barber limit reached', 403);

    const barber = await barberRepository.create(data);
    return barber.toSafeObject();
  }

  async update(id: string, data: Partial<IBarber>, currentUserId?: string) {
    const barber = await barberRepository.findById(id);
    if (!barber) throw new AppError('Barber not found', 404);

    // Self deactivation check
    if (currentUserId && id === currentUserId && data.isActive === false) {
      throw new AppError('Cannot deactivate your own account', 400);
    }

    // Check email duplication
    if (data.email) {
      const existingEmail = await barberRepository.findByEmail(data.email, id);
      if (existingEmail) throw new AppError('Email already in use', 409);
    }

    // Check phone duplication
    if (data.phone) {
      const existingPhone = await barberRepository.findByPhone(data.phone, id);
      if (existingPhone) throw new AppError('Phone already in use', 409);
    }

    const updatedBarber = await barberRepository.update(id, data);
    return updatedBarber?.toSafeObject();
  }

  async delete(id: string, currentUserId?: string) {
    if (currentUserId && id === currentUserId) {
      throw new AppError('Cannot delete your own account', 400);
    }

    const barber = await barberRepository.findById(id);
    if (!barber) throw new AppError('Barber not found', 404);

    // Check active bookings (need BookRepository, placeholder)
    // const hasBookings = await bookRepository.countActiveByBarberId(id);
    // if (hasBookings > 0) throw new AppError('Cannot delete barber with active bookings', 400);

    await barberRepository.delete(id);
  }
}

export const barberService = new BarberService();
