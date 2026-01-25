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
      barbers: data,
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

  async getStats(barberId: string, filters?: { startDate?: string; endDate?: string }) {
    const barber = await barberRepository.findById(barberId);
    if (!barber) throw new AppError('Barber not found', 404);

    let start: Date;
    let end: Date;

    if (filters?.startDate && filters?.endDate) {
      // Assuming format YYYY-MM-DD
      start = new Date(filters.startDate);
      // Ajuste para garantir início do dia (considerando UTC/Local)
      // Uma abordagem segura se vier YYYY-MM-DD é adicionar T00:00:00 se não tiver hora
      if (!filters.startDate.includes('T')) {
        start = new Date(`${filters.startDate}T00:00:00`);
      }

      end = new Date(filters.endDate);
      if (!filters.endDate.includes('T')) {
        end = new Date(`${filters.endDate}T23:59:59.999`);
      }
    } else {
      const now = new Date();
      start = new Date(now.getFullYear(), now.getMonth(), 1); // 1st day of current month
      end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999); // last day of current month
    }

    const dateFilter = { $gte: start, $lte: end };

    // Total bookings (for the specific barber within range)
    const totalBookings = await bookingRepository.count({
      barberId,
      date: dateFilter
    });

    // Completed bookings
    const completedBookings = await bookingRepository.count({
      barberId,
      status: 'completed',
      date: dateFilter
    });

    // Paid bookings
    const paidBookings = await bookingRepository.count({
      barberId,
      status: 'completed',
      paymentStatus: 'paid',
      date: dateFilter
    });

    // Total revenue for this barber
    const revenueResult = await bookingRepository.aggregate([
      {
        $match: {
          barberId: barber._id,
          status: 'completed',
          paymentStatus: 'paid',
          date: dateFilter
        }
      },
      { $group: { _id: null, total: { $sum: '$totalPrice' } } }
    ]);

    const totalRevenue = revenueResult[0]?.total || 0;
    const commissionRate = barber.role === 'admin' ? 0 : (barber.commissionPercentage / 100);
    const adminEarnings = totalRevenue * commissionRate;
    const barberEarnings = totalRevenue - adminEarnings;

    let networkTotalCommission = 0;

    // If requesting stats for an admin, calculate the total commission collected from all other barbers
    if (barber.role === 'admin') {
      const { data: allBarbers } = await barberRepository.findAll({ role: 'barber' } as any);

      const allBarbersRevenue = await bookingRepository.aggregate([
        {
          $match: {
            status: 'completed',
            paymentStatus: 'paid',
            date: dateFilter,
            barberId: { $in: allBarbers.map(b => b._id) }
          }
        },
        {
          $group: {
            _id: '$barberId',
            totalRevenue: { $sum: '$totalPrice' }
          }
        }
      ]);

      networkTotalCommission = allBarbersRevenue.reduce((acc, curr) => {
        const b = allBarbers.find(barber => barber._id.toString() === curr._id.toString());
        if (b) {
          const comm = (b.commissionPercentage || 0) / 100;
          return acc + (curr.totalRevenue * comm);
        }
        return acc;
      }, 0);
    }

    return {
      totalBookings,
      completedBookings,
      paidBookings,
      totalRevenue,
      barberEarnings,
      adminEarnings,
      commissionPercentage: barber.commissionPercentage,
      networkTotalCommission: barber.role === 'admin' ? networkTotalCommission : undefined,
      period: {
        start,
        end
      }
    };
  }

  async create(data: Partial<IBarber>) {
    if (data.email) {
      const existingEmail = await barberRepository.findByEmail(data.email);
      if (existingEmail) throw new AppError('Email already in use', 409);
    }

    if (data.phone) {
      const existingPhone = await barberRepository.findByPhone(data.phone);
      if (existingPhone) throw new AppError('Phone already in use', 409);
    }



    const barber = await barberRepository.create(data);
    return barber.toSafeObject();
  }

  async update(id: string, data: Partial<IBarber>, currentUserId?: string) {
    const barber = await barberRepository.findById(id);
    if (!barber) throw new AppError('Barber not found', 404);

    if (currentUserId && id === currentUserId && data.isActive === false) {
      throw new AppError('Cannot deactivate your own account', 400);
    }

    if (data.email) {
      const existingEmail = await barberRepository.findByEmail(data.email, id);
      if (existingEmail) throw new AppError('Email already in use', 409);
    }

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



    await barberRepository.delete(id);
  }
}

export const barberService = new BarberService();
