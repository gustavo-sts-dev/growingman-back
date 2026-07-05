import { prisma } from '../../../shared/plugins/prisma';
import { startOfDay, endOfDay, subDays, format } from 'date-fns';

export class DashboardService {
  async getOverviewStats(tenantId: string, barberId?: string) {
    const today = new Date();
    const start = startOfDay(today);
    const end = endOfDay(today);

    const bookingWhere: any = {
      tenant_id: tenantId,
      start_time: {
        gte: start,
        lte: end,
      },
      status: {
        notIn: ['CANCELLED']
      }
    };

    const revenueWhere: any = {
      tenant_id: tenantId,
      start_time: {
        gte: start,
        lte: end,
      },
      status: {
        in: ['CONFIRMED', 'COMPLETED']
      }
    };

    if (barberId) {
      bookingWhere.items = { some: { barber_profile: { user_id: barberId } } };
      revenueWhere.items = { some: { barber_profile: { user_id: barberId } } };
    }

    // 1. Agendamentos de Hoje
    const bookingsToday = await prisma.booking.count({
      where: bookingWhere
    });

    // 2. Faturamento Hoje (bookings CONFIRMED ou COMPLETED que ocorrem hoje)
    const revenueAggregation = await prisma.booking.aggregate({
      _sum: {
        total_amount: true,
      },
      where: revenueWhere
    });

    // 3. Novos Clientes Hoje (criados hoje)
    const newCustomersToday = await prisma.user.count({
      where: {
        tenant_id: tenantId,
        role: 'CLIENT',
        created_at: {
          gte: start,
          lte: end,
        }
      }
    });

    return {
      revenueToday: Number(revenueAggregation._sum.total_amount || 0),
      bookingsToday,
      newCustomersToday,
    };
  }

  /**
   * Série dos últimos N dias (default 7): faturamento e nº de agendamentos por dia.
   * Usado para os gráficos da home do dashboard.
   */
  async getRevenueSeries(tenantId: string, days = 7, barberId?: string) {
    const today = new Date();
    const start = startOfDay(subDays(today, days - 1));
    const end = endOfDay(today);

    const where: any = {
      tenant_id: tenantId,
      start_time: { gte: start, lte: end },
      status: { in: ['CONFIRMED', 'COMPLETED'] },
    };
    if (barberId) {
      where.items = { some: { barber_profile: { user_id: barberId } } };
    }

    const bookings = await prisma.booking.findMany({
      where,
      select: { start_time: true, total_amount: true },
    });

    // Inicializa os buckets de cada dia (na ordem cronológica).
    const buckets: Record<string, { date: string; revenue: number; bookings: number }> = {};
    for (let i = 0; i < days; i++) {
      const d = format(subDays(today, days - 1 - i), 'yyyy-MM-dd');
      buckets[d] = { date: d, revenue: 0, bookings: 0 };
    }

    for (const b of bookings) {
      const key = format(b.start_time, 'yyyy-MM-dd');
      if (buckets[key]) {
        buckets[key].revenue += Number(b.total_amount || 0);
        buckets[key].bookings += 1;
      }
    }

    return Object.values(buckets);
  }
}

export const dashboardService = new DashboardService();
