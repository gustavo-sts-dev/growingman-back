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

// Cache simples em memória (5 minutos)
interface CacheEntry {
  data: any;
  timestamp: number;
}

const cache = new Map<string, CacheEntry>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutos

function getCached(key: string): any | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL) {
    cache.delete(key);
    return null;
  }
  return entry.data;
}

function setCache(key: string, data: any): void {
  cache.set(key, { data, timestamp: Date.now() });
}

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
      // Cache key baseado nos parâmetros
      const cacheKey = `overview:${timeRange}:${barberId || "all"}`;
      const cached = getCached(cacheKey);
      if (cached) return cached;

      const { startDate, endDate } = this.getDateRange(timeRange);
      const todayStart = getBrazilianDayStart();
      const todayEnd = getBrazilianDayEnd();

      const barberFilterValue =
        barberId && mongoose.isValidObjectId(barberId)
          ? mongoose.Types.ObjectId.createFromHexString(barberId)
          : null;

      const dateFilter: any = { date: { $gte: startDate, $lte: endDate } };
      if (barberFilterValue) dateFilter.barberId = barberFilterValue;

      // OTIMIZAÇÃO 1: Executar queries de sistema em paralelo apenas se necessário
      const systemStatsPromise = barberId
        ? Promise.resolve([0, 0, 10]) // Se filtrar por barbeiro, não precisa contar todos
        : Promise.all([
            barberRepository.count(),
            barberRepository.count({ isActive: true }),
            settingRepository.getValue("maxBarbers", 10),
          ]);

      // OTIMIZAÇÃO 2: Agregação única mais eficiente
      const [systemStats, mainAggregation] = await Promise.all([
        systemStatsPromise,
        bookingRepository.aggregate([
          { $match: dateFilter },
          {
            $facet: {
              // Métricas principais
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
                      $sum: { $cond: [{ $eq: ["$status", "no-show"] }, 1, 0] },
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
              // Distribuição de status
              statusDist: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
              // Horários populares
              popularSlots: [
                {
                  $group: {
                    _id: { $substr: ["$time", 0, 2] },
                    count: { $sum: 1 },
                  },
                },
                { $sort: { _id: 1 } },
              ],
              // Tendência diária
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
                        timezone: "America/Sao_Paulo",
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
              // Top barbeiros (apenas se não houver filtro de barbeiro)
              topBarbers: barberFilterValue
                ? []
                : [
                    { $match: { status: "completed" } },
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
                    {
                      $project: {
                        name: "$barber.fullName",
                        bookings: 1,
                        revenue: 1,
                      },
                    },
                  ],
              // Últimos agendamentos - OTIMIZADO: apenas IDs e campos necessários
              recentBookings: [
                { $sort: { date: -1, time: -1 } },
                { $limit: 5 },
                {
                  $lookup: {
                    from: "services",
                    localField: "serviceId",
                    foreignField: "_id",
                    as: "service",
                  },
                },
                {
                  $lookup: {
                    from: "barbers",
                    localField: "barberId",
                    foreignField: "_id",
                    as: "barber",
                  },
                },
                {
                  $project: {
                    _id: 1,
                    customerName: 1,
                    date: 1,
                    time: 1,
                    status: 1,
                    totalPrice: 1,
                    serviceName: { $arrayElemAt: ["$service.name", 0] },
                    barberName: { $arrayElemAt: ["$barber.fullName", 0] },
                  },
                },
              ],
            },
          },
        ]),
      ]);

      const [totalBarbers, activeBarbers, maxBarbers] = systemStats;
      const agg = mainAggregation[0];
      const metrics = agg.metrics[0] || {
        total: 0,
        pendingConfirmed: 0,
        completed: 0,
        cancelled: 0,
        noShow: 0,
        revenue: 0,
        today: 0,
      };

      const result = {
        barbers: barberId
          ? null // Não retornar stats de barbeiros se houver filtro
          : {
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
          average:
            metrics.completed > 0 ? metrics.revenue / metrics.completed : 0,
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
          topBarbers: agg.topBarbers || [],
          popularTimeSlots: agg.popularSlots.map((t: any) => ({
            hour: `${t._id}:00`,
            count: t.count,
          })),
        },
        recentBookings: agg.recentBookings.map((b: any) => ({
          _id: b._id,
          clientName: b.customerName,
          serviceName: b.serviceName,
          barberName: b.barberName,
          date: b.date,
          time: b.time,
          status: b.status,
          price: b.totalPrice,
        })),
      };

      // Cachear resultado
      setCache(cacheKey, result);

      return result;
    } catch (error) {
      console.error("[Dashboard] Error:", error);
      throw error;
    }
  }

  async getBarberStats(queryParams: any) {
    const {
      page = 1,
      limit = 10,
      search,
      status,
      timeRange = "ano",
    } = queryParams;

    // Cache key
    const cacheKey = `barberStats:${page}:${limit}:${search || ""}:${status || "all"}:${timeRange}`;
    const cached = getCached(cacheKey);
    if (cached) return cached;

    const { startDate } = this.getDateRange(timeRange);

    const filters: any = {};
    if (search) filters.search = search;
    if (status && status !== "all") filters.isActive = status === "active";

    // OTIMIZAÇÃO: Buscar barbeiros e stats em paralelo
    const [{ data: barbers, total }, statsInBatch] = await Promise.all([
      barberRepository.findAll(filters, {
        skip: (page - 1) * limit,
        limit,
      }),
      // Stats para TODOS os barbeiros da página de uma vez
      (async () => {
        const barberIds = await barberRepository
          .findAll(filters, {
            skip: (page - 1) * limit,
            limit,
          })
          .then((res) => res.data.map((b) => b._id));

        if (barberIds.length === 0) return [];

        return bookingRepository.aggregate([
          {
            $match: {
              barberId: { $in: barberIds },
              date: { $gte: startDate },
            },
          },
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
      })(),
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

    const result = {
      barbers: barbersWithStats,
      pagination: {
        current: page,
        pages: Math.ceil(total / limit),
        total,
        limit,
      },
    };

    // Cachear resultado
    setCache(cacheKey, result);

    return result;
  }
}

export const dashboardService = new DashboardService();
