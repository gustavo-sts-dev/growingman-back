import { prisma } from '../../../shared/plugins/prisma';
import { subDays } from 'date-fns';
import {
  getBrazilianDayStart,
  getBrazilianDayEnd,
  getBrazilianYMD,
} from '../../../shared/utils/timezone';

export class DashboardService {
  async getOverviewStats(tenantId: string, barberId?: string) {
    // TZ: "hoje" é o dia no fuso da barbearia (America/Sao_Paulo), NÃO o dia do
    // servidor. startOfDay/endOfDay do date-fns usam o fuso do processo (UTC no
    // Vercel), então um booking das 22h BR cairia no dia UTC seguinte e sumiria
    // do "hoje". Os helpers BR ancoram o intervalo no fuso correto.
    // TODO(fuso-por-tenant): derivar o fuso do tenant quando o schema suportar.
    const today = new Date();
    const start = getBrazilianDayStart(today);
    const end = getBrazilianDayEnd(today);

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

    // PERF: as 3 métricas são leituras independentes → Promise.all (antes eram
    // 3 round-trips sequenciais ao banco na rota mais acessada do dashboard).
    const [bookingsToday, revenueAggregation, newCustomersToday] = await Promise.all([
      // 1. Agendamentos de Hoje
      prisma.booking.count({ where: bookingWhere }),
      // 2. Faturamento Hoje (bookings CONFIRMED ou COMPLETED que ocorrem hoje)
      prisma.booking.aggregate({
        _sum: { total_amount: true },
        where: revenueWhere,
      }),
      // 3. Novos Clientes Hoje (criados hoje)
      prisma.user.count({
        where: {
          tenant_id: tenantId,
          role: 'CLIENT',
          created_at: { gte: start, lte: end },
        },
      }),
    ]);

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
    // TZ: janela e buckets ancorados no fuso da barbearia (America/Sao_Paulo).
    // A versão anterior usava startOfDay/endOfDay/format do date-fns, que operam
    // no fuso do processo (UTC no Vercel) — os limites do dia e o bucketing
    // ficavam deslocados, jogando bookings noturnos para o dia errado do gráfico.
    // TODO(fuso-por-tenant): usar o fuso do tenant quando o schema suportar.
    const today = new Date();
    const start = getBrazilianDayStart(subDays(today, days - 1));
    const end = getBrazilianDayEnd(today);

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

    // Inicializa os buckets de cada dia (na ordem cronológica), com a chave YMD
    // no fuso BR para casar com o bucketing dos bookings.
    const buckets: Record<string, { date: string; revenue: number; bookings: number }> = {};
    for (let i = 0; i < days; i++) {
      const d = getBrazilianYMD(subDays(today, days - 1 - i));
      buckets[d] = { date: d, revenue: 0, bookings: 0 };
    }

    for (const b of bookings) {
      const key = getBrazilianYMD(b.start_time);
      if (buckets[key]) {
        buckets[key].revenue += Number(b.total_amount || 0);
        buckets[key].bookings += 1;
      }
    }

    return Object.values(buckets);
  }
}

export const dashboardService = new DashboardService();
