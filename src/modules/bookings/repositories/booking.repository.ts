import { Booking, IBooking } from '../models/booking.model';
import mongoose from 'mongoose';

export class BookingRepository {
  async create(data: Partial<IBooking>) {
    return await Booking.create(data);
  }

  async findById(id: string) {
    return await Booking.findById(id).populate('serviceId').populate('barberId', 'fullName');
  }

  async update(id: string, data: Partial<IBooking>) {
    return await Booking.findByIdAndUpdate(id, data, { new: true });
  }


  async findOverlapping(barberId: string, date: Date, time: string) {
    const startOfDay = new Date(date);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(date);
    endOfDay.setHours(23, 59, 59, 999);

    return await Booking.findOne({
      barberId,
      date: { $gte: startOfDay, $lte: endOfDay },
      time,
      status: { $in: ['pending', 'confirmed'] }
    });
  }

  async findAll(filters: any = {}, pagination: { skip?: number, limit?: number } = {}) {
    const query: any = {};

    if (filters.barberId) query.barberId = filters.barberId;
    if (filters.status) query.status = filters.status;


    if (filters.date) {

      if (typeof filters.date === 'object' && (filters.date.$gte || filters.date.$lte)) {
        query.date = filters.date;
      } else {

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

    const findQuery = Booking.find(query)
      .populate('serviceId', 'name duration price')
      .populate('barberId', 'fullName')
      .sort({ date: -1, time: -1 });

    if (pagination.skip !== undefined) findQuery.skip(pagination.skip);
    if (pagination.limit !== undefined) findQuery.limit(pagination.limit);

    const [data, total] = await Promise.all([
      findQuery,
      Booking.countDocuments(query)
    ]);

    return { data, total };
  }

  async count(query: any = {}) {
    return await Booking.countDocuments(query);
  }

  async aggregate(pipeline: any[]) {
    return await Booking.aggregate(pipeline);
  }
}

export const bookingRepository = new BookingRepository();
