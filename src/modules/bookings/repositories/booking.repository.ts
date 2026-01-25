import mongoose from "mongoose";
import {
  getBrazilianDayEnd,
  parseBrazilianDate,
} from "@/shared/utils/timezone";
import { Booking, IBooking } from "../models/booking.model";

export class BookingRepository {
  async create(data: Partial<IBooking>) {
    return await Booking.create(data);
  }

  async findById(id: string) {
    // Adicionado .lean() para performance em leitura simples
    return await Booking.findById(id)
      .populate("serviceId")
      .populate("barberId", "fullName")
      .lean();
  }

  async update(id: string, data: Partial<IBooking>) {
    return await Booking.findByIdAndUpdate(id, data, { new: true }).lean();
  }

  async findOverlapping(barberId: string, date: Date, time: string) {
    const startOfDay = new Date(date);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(date);
    endOfDay.setHours(23, 59, 59, 999);

    // Adicionado .select('_id') pois só precisamos saber se existe, e .lean()
    return await Booking.findOne({
      barberId,
      date: { $gte: startOfDay, $lte: endOfDay },
      time,
      status: { $in: ["pending", "confirmed"] },
    })
      .select("_id")
      .lean();
  }

  async findAll(
    filters: any = {},
    pagination: { skip?: number; limit?: number } = {},
  ) {
    const query: any = {};


    if (filters.barberId) {
      try {
        query.barberId = new mongoose.Types.ObjectId(filters.barberId);
      } catch (e) {
        query.barberId = filters.barberId;
      }
    }

    if (filters.status && filters.status !== "all") {
      query.status = filters.status;
    }

    if (filters.date) {
      if (
        typeof filters.date === "object" &&
        (filters.date.$gte || filters.date.$lte)
      ) {
        query.date = filters.date;
      } else {
        const dateStr = filters.date.toString().split("T")[0];
        const start = parseBrazilianDate(dateStr);
        const end = getBrazilianDayEnd(start);
        query.date = { $gte: start, $lte: end };
      }
    }

    if (filters.createdAtStart) {
      query.createdAt = { $gte: new Date(filters.createdAtStart) };
    }

    if (filters.search) {
      const searchRegex = new RegExp(filters.search, "i");
      query.$or = [
        { customerName: searchRegex },
        { customerPhone: searchRegex },
      ];
    }

    // Adicionado .lean() para acelerar a listagem e reduzir uso de memória
    const findQuery = Booking.find(query)
      .populate("serviceId", "name duration price")
      .populate("barberId", "fullName")
      .sort({ date: -1, time: -1 })
      .lean();

    if (pagination.skip !== undefined) findQuery.skip(pagination.skip);
    if (pagination.limit !== undefined) findQuery.limit(pagination.limit);

    const [data, total] = await Promise.all([
      findQuery,
      Booking.countDocuments(query),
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
