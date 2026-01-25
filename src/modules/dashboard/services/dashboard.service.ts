import mongoose from "mongoose";
import { barberRepository } from "../../barbers/repositories/barber.repository";
import { bookingRepository } from "../../bookings/repositories/booking.repository";
import { settingRepository } from "../../settings/repositories/setting.repository";
import {
  getBrazilianDayStart,
  getBrazilianDayEnd,
  getBrazilianYMD,
  parseBrazilianDate,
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
    const [yearStr, monthStr] = nowYMD.split("-");
    const year = parseInt(yearStr);
    const month = parseInt(monthStr);

    let startYMD = nowYMD;
    let endYMD = nowYMD;

    switch (timeRange) {
      case "hoje":
        break;
      case "semana": {
        const midnight = parseBrazilianDate(nowYMD);
        midnight.setDate(midnight.getDate() - 7);
        startYMD = getBrazilianYMD(midnight);
        break;
      }
      case "mes": {
        startYMD = `${year}-${month.toString().padStart(2, "0")}-01`;
        const nextMonth = month === 12 ? 1 : month + 1;
        const nextYear = month === 12 ? year + 1 : year;
        const firstOfNext = parseBrazilianDate(
          `${nextYear}-${nextMonth.toString().padStart(2, "0")}-01`,
        );
        firstOfNext.setDate(firstOfNext.getDate() - 1);
        endYMD = getBrazilianYMD(firstOfNext);
        break;
      }
      case "trimestre": {
        const qStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
        startYMD = `${year}-${qStartMonth.toString().padStart(2, "0")}-01`;
        const qEndMonth = qStartMonth + 3;
        const qEndYear = qEndMonth > 12 ? year + 1 : year;
        const safeQEndMonth = qEndMonth > 12 ? 1 : qEndMonth;
        const firstOfNextQ = parseBrazilianDate(
          `${qEndYear}-${safeQEndMonth.toString().padStart(2, "0")}-01`,
        );
        firstOfNextQ.setDate(firstOfNextQ.getDate() - 1);
        endYMD = getBrazilianYMD(firstOfNextQ);
        break;
      }
      case "semestre": {
        const sStartMonth = Math.floor((month - 1) / 6) * 6 + 1;
        startYMD = `${year}-${sStartMonth.toString().padStart(2, "0")}-01`;
        const sEndMonth = sStartMonth + 6;
        const sEndYear = sEndMonth > 12 ? year + 1 : year;
        const safeSEndMonth = sEndMonth > 12 ? 1 : sEndMonth;
        const firstOfNextS = parseBrazilianDate(
          `${sEndYear}-${safeSEndMonth.toString().padStart(2, "0")}-01`,
        );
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
      endDate: getBrazilianDayEnd(parseBrazilianDate(endYMD)),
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
    barberId?: string,
  ) {
    try {
      const { startDate, endDate } = this.getDateRange(timeRange);
      const todayStart = getBrazilianDayStart();
      const todayEnd = getBrazilianDayEnd();

      const barberFilterValue =
        barberId && mongoose.isValidObjectId(barberId)
          ? new mongoose.Types.ObjectId(barberId)
          : null;

      const dateFilter: any = { date: { $gte: startDate, $lte: endDate } };
      if (barberFilterValue) dateFilter.barberId = barberFilterValue;

      const [systemStats, bookingAggregations, recentBookingsData] =
        await Promise.all([
          Promise.all([
            barberRepository.count(),
            barberRepository.count({ isActive: true }),
            settingRepository.getValue("maxBarbers", 10),
          ]),
          bookingRepository.aggregate([
            { $match: dateFilter },
            {
              $facet: {
                metrics: [
                  {
                    $group: {
                      _id: null,
                      total: { $sum: 1 },
                      pendingConfirmed: {
                        $sum: {
                          $cond: [
                            { $in: ["$status", ["pending", "confirmed"]] },
                            1,
                            0,
                          ],
                        },
                      },
                      completed: {
                        $sum: {
                          $cond: [{ $eq: ["$status", "completed"] }, 1, 0],
                        },
                      },
                      cancelled: {
                        $sum: {
                          $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0],
                        },
                      },
                      noShow: {
                        $sum: {
                          $cond: [{ $eq: ["$status", "no-show"] }, 1, 0],
                        },
                      },
                      revenue: {
                        $sum: {
                          $cond: [
                            { $eq: ["$status", "completed"] },
                            "$totalPrice",
                            0,
                          ],
                        },
                      },
                      today: {
                        $sum: {
                          $cond: [
                            {
                              $and: [
                                { $gte: ["$date", todayStart] },
                                { $lte: ["$date", todayEnd] },
                                // CORREÇÃO: Uso de $not + $in em vez de $nin
                                {
                                  $not: {
                                    $in: ["$status", ["cancelled", "no-show"]],
                                  },
                                },
                              ],
                            },
                            1,
                            0,
                          ],
                        },
                      },
                    },
                  },
                ],
                statusDist: [
                  { $group: { _id: "$status", count: { $sum: 1 } } },
                ],
                popularSlots: [
                  {
                    $group: {
                      _id: { $substr: ["$time", 0, 2] },
                      count: { $sum: 1 },
                    },
                  },
                  { $sort: { _id: 1 } },
                ],
                dailyTrend: [
                  {
                    $group: {
                      _id: {
                        $dateToString: {
                          format:
                            timeRange === "semestre" || timeRange === "ano"
                              ? "%Y-%m"
                              : "%Y-%m-%d",
                          date: "$date",
                          timezone: "America/Sao_Paulo"
                        },
                      },
                      bookings: { $sum: 1 },
                      revenue: {
                        $sum: {
                          $cond: [
                            { $eq: ["$status", "completed"] },
                            "$totalPrice",
                            0,
                          ],
                        },
                      },
                    },
                  },
                  { $sort: { _id: 1 } },
                ],
              },
            },
          ]),
          bookingRepository.findAll(dateFilter, { limit: 5 }),
        ]);

      const [totalBarbers, activeBarbers, maxBarbers] = systemStats;
      const agg = bookingAggregations[0];
      const metrics = agg.metrics[0] || {
        total: 0,
        pendingConfirmed: 0,
        completed: 0,
        cancelled: 0,
        noShow: 0,
        revenue: 0,
        today: 0,
      };

      const topBarbers = await bookingRepository.aggregate([
        { $match: { ...dateFilter, status: "completed" } },
        {
          $group: {
            _id: "$barberId",
            bookings: { $sum: 1 },
            revenue: { $sum: "$totalPrice" },
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 5 },
        {
          $lookup: {
            from: "barbers",
            localField: "_id",
            foreignField: "_id",
            as: "barber",
          },
        },
        { $unwind: "$barber" },
        { $project: { name: "$barber.fullName", bookings: 1, revenue: 1 } },
      ]);

      return {
        barbers: {
          total: totalBarbers,
          active: activeBarbers,
          inactive: totalBarbers - activeBarbers,
          maxAllowed: Number(maxBarbers),
        },
        bookings: {
          total: metrics.total,
          active: metrics.pendingConfirmed,
          completed: metrics.completed,
          cancelled: metrics.cancelled,
          noShow: metrics.noShow,
          today: metrics.today,
          conversionRate:
            metrics.total > 0
              ? Number(
                (
                  (metrics.completed /
                    (metrics.total - metrics.cancelled - metrics.noShow)) *
                  100
                ).toFixed(1),
              )
              : 0,
        },
        revenue: {
          total: metrics.revenue,
          average: metrics.total > 0 ? metrics.revenue / metrics.total : 0,
        },
        charts: {
          dailyTrend: agg.dailyTrend.map((d: any) => ({
            date: d._id,
            bookings: d.bookings,
            revenue: d.revenue,
          })),
          statusDistribution: agg.statusDist.map((s: any) => ({
            status: s._id,
            count: s.count,
          })),
          topBarbers,
          popularTimeSlots: agg.popularSlots.map((t: any) => ({
            hour: `${t._id}:00`,
            count: t.count,
          })),
        },
        recentBookings: recentBookingsData.data.map((b: any) => ({
          _id: b._id,
          clientName: b.customerName,
          serviceName: b.serviceId?.name,
          barberName: b.barberId?.fullName,
          date: b.date,
          time: b.time,
          status: b.status,
          price: b.totalPrice,
        })),
      };
    } catch (error) {
      console.error("[Dashboard] Error:", error);
      throw error;
    }
  }

  async getBarberStats(queryParams: any) {
    const { page, limit, search, status, timeRange } = queryParams;
    const { startDate } = this.getDateRange(timeRange || "ano");

    const filters: any = {};
    if (search) filters.search = search;
    if (status && status !== "all") filters.isActive = status === "active";

    const { data: barbers, total } = await barberRepository.findAll(filters, {
      skip: (page - 1) * limit,
      limit,
    });

    const barberIds = barbers.map((b) => b._id);
    const statsInBatch = await bookingRepository.aggregate([
      { $match: { barberId: { $in: barberIds }, date: { $gte: startDate } } },
      {
        $group: {
          _id: "$barberId",
          totalBookings: { $sum: 1 },
          completedBookings: {
            $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
          },
          totalRevenue: {
            $sum: {
              $cond: [{ $eq: ["$status", "completed"] }, "$totalPrice", 0],
            },
          },
        },
      },
    ]);

    const statsMap = new Map(statsInBatch.map((s) => [s._id.toString(), s]));

    const barbersWithStats = barbers.map((barber) => {
      const bStats = statsMap.get(barber._id.toString()) || {
        totalBookings: 0,
        completedBookings: 0,
        totalRevenue: 0,
      };
      const { password, ...safeBarber } = (
        (barber as any).toObject ? (barber as any).toObject() : barber
      ) as any;
      return { ...safeBarber, stats: bStats };
    });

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
