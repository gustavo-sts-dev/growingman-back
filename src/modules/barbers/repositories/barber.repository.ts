import mongoose from "mongoose";
import { Barber, IBarber } from "../models/barber.model";
import { Booking } from "../../bookings/models/booking.model";
import {
  getBrazilianNow,
  getBrazilianDayStart,
  getBrazilianDayEnd,
} from "../../../shared/utils/timezone";
import { settingRepository } from "@/modules/settings/repositories/setting.repository";

export class BarberRepository {
  async findById(id: string) {
    return await Barber.findById(id).select("-password").lean();
  }

  async findByIdWithStats(id: string) {
    const barberRaw = await Barber.findById(id).select("-password");
    if (!barberRaw) return null;

    const barber = barberRaw.toObject();
    const now = getBrazilianNow();

    const monthStart = new Date(
      now.getFullYear(),
      now.getMonth(),
      1,
      0,
      0,
      0,
      0,
    );
    const monthEnd = new Date(
      now.getFullYear(),
      now.getMonth() + 1,
      0,
      23,
      59,
      59,
      999,
    );

    const todayStart = getBrazilianDayStart();
    const todayEnd = getBrazilianDayEnd();

    const stats = await Booking.aggregate([
      {
        $match: {
          barberId: new (mongoose.Types.ObjectId as any)(id),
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
      commissionPercentage: await settingRepository.getValue("commissionPercentage") as number,
    };
  }

  async findAll(
    filters: any = {},
    pagination: { skip?: number; limit?: number } = {},
  ) {
    const query: any = {};
    if (filters.isActive !== undefined) query.isActive = filters.isActive;
    if (filters.search) {
      query.$or = [
        { fullName: { $regex: filters.search, $options: "i" } },
        { email: { $regex: filters.search, $options: "i" } },
      ];
    }
    const findQuery = Barber.find(query)
      .select("-password -commissionPercentage -profileImage")
      .sort({ fullName: 1 }).lean();
    if (pagination.skip !== undefined) findQuery.skip(pagination.skip);
    if (pagination.limit !== undefined) findQuery.limit(pagination.limit);
    const [barbers, commissionPercentage, total] = await Promise.all([
      findQuery,
      settingRepository.getValue("commissionPercentage"),
      Barber.countDocuments(query),
    ]);

    const data = barbers.map((barber) => {
      return { ...barber, commissionPercentage: commissionPercentage as number };
    });

    return { data, total };
  }

  async findByEmail(email: string, excludeId?: string) {
    const query: any = { email };
    if (excludeId) query._id = { $ne: excludeId };
    return await Barber.findOne(query);
  }

  async findByPhone(phone: string, excludeId?: string) {
    const query: any = { phone };
    if (excludeId) query._id = { $ne: excludeId };
    return await Barber.findOne(query);
  }

  async create(data: Partial<IBarber>) {
    return await Barber.create(data);
  }

  async update(id: string, data: Partial<IBarber>) {
    return await Barber.findByIdAndUpdate(id, data, { new: true });
  }

  async delete(id: string) {
    return await Barber.findByIdAndDelete(id);
  }

  async count(query: any = {}) {
    return await Barber.countDocuments(query);
  }

  async updateLastLogin(id: string) {
    return await Barber.findByIdAndUpdate(id, { lastLogin: new Date() });
  }
}

export const barberRepository = new BarberRepository();
