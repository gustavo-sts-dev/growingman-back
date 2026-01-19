import mongoose from 'mongoose';
import { barberRepository } from "../../barbers/repositories/barber.repository";
import { bookingRepository } from "../../bookings/repositories/booking.repository";
import { settingRepository } from "../../settings/repositories/setting.repository";
import {
  getBrazilianNow,
  getBrazilianDayStart,
  getBrazilianDayEnd,
  getBrazilianYMD,
  parseBrazilianDate
} from "../../../shared/utils/timezone";

export class DashboardService {
  private getDateRange(
    timeRange:
      | "hoje"
      | "semana"
      | "mes"
      | "trimestre"
      | "semestre"
      | "ano" = "mes",
  ) {
    const nowYMD = getBrazilianYMD();
    const [yearStr, monthStr, dayStr] = nowYMD.split('-');
    const year = parseInt(yearStr);
    const month = parseInt(monthStr); // 1-12
    const day = parseInt(dayStr);

    let startYMD = nowYMD;
    let endYMD = nowYMD;

    switch (timeRange) {
      case "hoje":
        // Already set
        break;
      case "semana": {
        // Simple manual date math or use Date object safely
        // To avoid complexity, using Safe Date Object:
        // 1. Get Brazil Midnight of Today
        const midnight = parseBrazilianDate(nowYMD);
        // 2. Subtract 7 days (Date object handles month boundaries safely)
        midnight.setDate(midnight.getDate() - 7);
        // 3. Convert back to YMD
        startYMD = getBrazilianYMD(midnight);
        break;
      }
      case "mes":
        startYMD = `${year}-${month.toString().padStart(2, '0')}-01`;
        // End is last day of month.
        // Get first day of NEXT month, subtract 1 day.
        // Safer: Logic handled by Date object.
        {
          const firstNext = new Date(year, month, 1); // This uses Local UTC, be careful.
          // Better: Use parseBrazilianDate to get safely anchored date
          // Start: 1st of current
          // End: Last of current
          // Let's rely on getBrazilianDayEnd logic later. 
          // Just need Start/End YMDs or Objects.

          // Start Date Object (Anchored T03:00Z)
          const start = parseBrazilianDate(startYMD);

          // End Date Object (Start of next month - 1 ms? No, whole day)
          // Let's set End Date Object to Last Day of Month
          const nextMonth = month === 12 ? 1 : month + 1;
          const nextYear = month === 12 ? year + 1 : year;
          const firstOfNext = parseBrazilianDate(`${nextYear}-${nextMonth.toString().padStart(2, '0')}-01`);
          firstOfNext.setDate(firstOfNext.getDate() - 1); // Last day of current

          endYMD = getBrazilianYMD(firstOfNext);
        }
        break;

      case "trimestre": {
        const qStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
        startYMD = `${year}-${qStartMonth.toString().padStart(2, '0')}-01`;

        const qEndMonth = qStartMonth + 3; // First month of NEXT quarter
        const qEndYear = qEndMonth > 12 ? year + 1 : year; // logic valid since qEndMonth can be 13
        const safeQEndMonth = qEndMonth > 12 ? 1 : qEndMonth;

        const firstOfNextQ = parseBrazilianDate(`${qEndYear}-${safeQEndMonth.toString().padStart(2, '0')}-01`);
        firstOfNextQ.setDate(firstOfNextQ.getDate() - 1);
        endYMD = getBrazilianYMD(firstOfNextQ);
        break;
      }
      case "semestre": {
        const sStartMonth = Math.floor((month - 1) / 6) * 6 + 1;
        startYMD = `${year}-${sStartMonth.toString().padStart(2, '0')}-01`;

        const sEndMonth = sStartMonth + 6;
        const sEndYear = sEndMonth > 12 ? year + 1 : year;
        const safeSEndMonth = sEndMonth > 12 ? 1 : sEndMonth;

        const firstOfNextS = parseBrazilianDate(`${sEndYear}-${safeSEndMonth.toString().padStart(2, '0')}-01`);
        firstOfNextS.setDate(firstOfNextS.getDate() - 1);
        endYMD = getBrazilianYMD(firstOfNextS);
        break;
      }
      case "ano":
        startYMD = `${year}-01-01`;
        endYMD = `${year}-12-31`;
        break;
    }

    return {
      startDate: getBrazilianDayStart(parseBrazilianDate(startYMD)),
      endDate: getBrazilianDayEnd(parseBrazilianDate(endYMD))
    };
  }

  async getOverviewStats(
    timeRange:
      | "hoje"
      | "semana"
      | "mes"
      | "trimestre"
      | "semestre"
      | "ano" = "mes",
    barberId?: string
  ) {
    try {
      const { startDate, endDate } = this.getDateRange(timeRange);

      let barberFilterValue: any = undefined;

      // Handle potential string "undefined" or "null" from frontend query params
      if (barberId && barberId !== "undefined" && barberId !== "null") {
        if (mongoose.isValidObjectId(barberId)) {
          barberFilterValue = mongoose.Types.ObjectId.createFromHexString(barberId);
        } else {
          barberFilterValue = barberId;
        }
      }

      // Base filter for date-ranged queries
      const dateFilter: any = { date: { $gte: startDate, $lte: endDate } };
      if (barberFilterValue) {
        dateFilter.barberId = barberFilterValue;
      }

      // Barbers stats - these are general system stats, maybe shouldn't be filtered by barberId?
      // If a barber is selected, we might want to know about THAT barber.
      // But 'activeBarbers' implies system health.
      // Let's keep them as system stats unless strictly requested otherwise,
      // but for "Top Barbers" and "Revenue" it DEFINITELY applies.
      // However, if filtering by barber, total/active/max might be less relevant or should be specific?
      // Let's keep system stats global for now, focusing filter on bookings/revenue.

      const totalBarbers = await barberRepository.count();
      const activeBarbers = (await barberRepository.findAll({ isActive: true }))
        .total;
      const maxBarbers = await settingRepository.getValue("maxBarbers", 10);

      // Bookings stats
      const totalBookings = await bookingRepository.count(dateFilter);
      const activeBookings = await bookingRepository.count({
        ...dateFilter,
        status: { $in: ["pending", "confirmed"] },
      });
      const completedBookings = await bookingRepository.count({
        ...dateFilter,
        status: "completed",
      });
      const cancelledBookings = await bookingRepository.count({
        ...dateFilter,
        status: "cancelled",
      });

      // Revenue stats
      const revenueStats = await bookingRepository.aggregate([
        {
          $match: {
            ...dateFilter,
            status: "completed",
          },
        },
        { $group: { _id: null, total: { $sum: "$totalPrice" } } },
      ]);
      const totalRevenue = revenueStats[0]?.total || 0;

      // Today's Bookings
      const todayStart = getBrazilianDayStart();
      const todayEnd = getBrazilianDayEnd();

      const todayQuery: any = {
        date: { $gte: todayStart, $lte: todayEnd },
        status: { $nin: ["cancelled", "no-show"] }
      };
      if (barberFilterValue) todayQuery.barberId = barberFilterValue;

      const todayBookings = await bookingRepository.count(todayQuery);

      // Recent Bookings
      const { data: recentDocs } = await bookingRepository.findAll(dateFilter, {
        limit: 5,
      });

      const recentBookings = recentDocs.map((b: any) => ({
        _id: b._id,
        clientName: b.customerName || "Cliente",
        serviceName: b.serviceId?.name || "Serviço Indisponível",
        barberName: b.barberId?.fullName || "Barbeiro Indisponível",
        date: b.date,
        time: b.time,
        status: b.status,
        price: b.totalPrice || 0,
      }));

      // Daily trend logic
      let groupFormat = "%Y-%m-%d";
      if (timeRange === "semestre" || timeRange === "ano") {
        groupFormat = "%Y-%m";
      }

      const trendStartDate = new Date(startDate);
      // Ensure trend matches filter
      const trendMatch: any = {
        date: { $gte: trendStartDate, $lte: endDate }
      };
      if (barberFilterValue) trendMatch.barberId = barberFilterValue;

      const dailyTrend = await bookingRepository.aggregate([
        { $match: trendMatch },
        {
          $group: {
            _id: { $dateToString: { format: groupFormat, date: "$date" } },
            bookings: { $sum: 1 },
            revenue: {
              $sum: {
                $cond: [{ $eq: ["$status", "completed"] }, "$totalPrice", 0],
              },
            },
          },
        },
        { $sort: { _id: 1 } },
      ]);

      const statusDistribution = await bookingRepository.aggregate([
        { $match: dateFilter },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]);

      const topBarbers = await bookingRepository.aggregate([
        {
          $match: {
            ...dateFilter,
            status: "completed",
          },
        },
        {
          $group: {
            _id: "$barberId",
            bookings: { $sum: 1 },
            revenue: { $sum: "$totalPrice" },
          },
        },
        {
          $lookup: {
            from: "barbers",
            localField: "_id",
            foreignField: "_id",
            as: "barber",
          },
        },
        { $unwind: "$barber" },
        {
          $project: {
            name: "$barber.fullName",
            bookings: 1,
            revenue: 1,
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 5 },
      ]);

      const popularTimeSlots = await bookingRepository.aggregate([
        { $match: dateFilter },
        {
          $group: {
            _id: { $substr: ["$time", 0, 2] },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]);

      const noShowBookings = await bookingRepository.count({
        ...dateFilter,
        status: "no-show",
      });

      const conversionRate =
        totalBookings > 0
          ? (
            (completedBookings /
              (totalBookings - cancelledBookings - noShowBookings)) *
            100
          ).toFixed(1)
          : 0;

      return {
        barbers: {
          total: totalBarbers,
          active: activeBarbers,
          inactive: totalBarbers - activeBarbers,
          maxAllowed: Number(maxBarbers),
        },
        bookings: {
          total: totalBookings,
          active: activeBookings,
          completed: completedBookings,
          cancelled: cancelledBookings,
          noShow: noShowBookings,
          today: todayBookings,
          conversionRate: Number(conversionRate),
        },
        revenue: {
          total: totalRevenue,
          average: totalBookings > 0 ? totalRevenue / totalBookings : 0,
        },
        charts: {
          dailyTrend: dailyTrend.map((d) => ({
            date: d._id,
            bookings: d.bookings,
            revenue: d.revenue,
          })),
          statusDistribution: statusDistribution.map((s) => ({
            status: s._id,
            count: s.count,
          })),
          topBarbers: topBarbers.map((b) => ({
            name: b.name,
            bookings: b.bookings,
            revenue: b.revenue,
          })),
          popularTimeSlots: popularTimeSlots.map((t) => ({
            hour: `${t._id}:00`,
            count: t.count,
          })),
        },
        recentBookings,
      };
    } catch (error) {
      console.error("[Dashboard] Error in getOverviewStats:", error);
      throw error;
    }
  }

  async getBarberStats(queryParams: any) {
    const { page, limit, search, status, timeRange } = queryParams;
    const filters: any = {};
    if (search) filters.search = search;
    if (status && status !== "all") filters.isActive = status === "active";

    const { data: barbers, total } = await barberRepository.findAll(filters, {
      skip: (page - 1) * limit,
      limit,
    });

    const { startDate: statsStartDate } = this.getDateRange(timeRange || "ano");

    const barbersWithStats = await Promise.all(
      barbers.map(async (barber) => {
        const barberId = barber._id;

        const totalBookings = await bookingRepository.count({
          barberId,
          date: { $gte: statsStartDate },
        });

        const completedBookings = await bookingRepository.count({
          barberId,
          status: "completed",
          date: { $gte: statsStartDate },
        });

        const revenueRes = await bookingRepository.aggregate([
          {
            $match: {
              barberId: barber._id,
              status: "completed",
              date: { $gte: statsStartDate },
            },
          },
          { $group: { _id: null, total: { $sum: "$totalPrice" } } },
        ]);

        const barberObj = barber.toObject ? barber.toObject() : barber;
        const { password, ...safeBarber } = barberObj as any;

        return {
          ...safeBarber,
          stats: {
            totalBookings,
            completedBookings,
            totalRevenue: revenueRes[0]?.total || 0,
          },
        };
      }),
    );

    return {
      barbers: barbersWithStats,
      pagination: {
        current: page,
        pages: Math.ceil(total / limit),
        total,
        limit,
      },
    };
  }
}

export const dashboardService = new DashboardService();
