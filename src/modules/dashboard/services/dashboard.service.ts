import { subDays } from 'date-fns';
import {
  getBrazilianDayStart,
  getBrazilianDayEnd,
  getBrazilianYMD,
} from '../../../shared/utils/timezone';
import { IDashboardRepository, dashboardRepository } from '../repositories/dashboard.repository';

/**
 * Regra de negócio do DASHBOARD. SRP: definição das JANELAS temporais no fuso da
 * barbearia (o que é "hoje" / "últimos N dias") e o bucketing da série. As
 * consultas agregadas vivem em `IDashboardRepository` (DIP).
 *
 * TZ: tudo ancorado em America/Sao_Paulo via helpers BR — date-fns startOfDay/
 * endOfDay usam o fuso do processo (UTC no Vercel) e deslocariam o dia.
 * TODO(fuso-por-tenant): derivar o fuso do tenant quando o schema suportar.
 */
export class DashboardService {
  constructor(private readonly repo: IDashboardRepository = dashboardRepository) {}

  async getOverviewStats(tenantId: string, barberId?: string) {
    const today = new Date();
    const window = { start: getBrazilianDayStart(today), end: getBrazilianDayEnd(today) };

    // 3 leituras independentes → paralelizadas (rota mais acessada do dashboard).
    const [bookingsToday, revenueToday, newCustomersToday] = await Promise.all([
      this.repo.countBookings(tenantId, window, barberId),
      this.repo.sumRevenue(tenantId, window, barberId),
      this.repo.countNewCustomers(tenantId, window),
    ]);

    return { revenueToday, bookingsToday, newCustomersToday };
  }

  /** Série dos últimos N dias (default 7): faturamento e nº de agendamentos por dia. */
  async getRevenueSeries(tenantId: string, days = 7, barberId?: string) {
    const today = new Date();
    const window = {
      start: getBrazilianDayStart(subDays(today, days - 1)),
      end: getBrazilianDayEnd(today),
    };

    const bookings = await this.repo.findSeriesBookings(tenantId, window, barberId);

    // Buckets por dia (ordem cronológica), chave YMD no fuso BR para casar com o
    // bucketing dos agendamentos.
    const buckets: Record<string, { date: string; revenue: number; bookings: number }> = {};
    for (let i = 0; i < days; i++) {
      const d = getBrazilianYMD(subDays(today, days - 1 - i));
      buckets[d] = { date: d, revenue: 0, bookings: 0 };
    }

    for (const b of bookings) {
      const key = getBrazilianYMD(b.start_time);
      const bucket = buckets[key];
      if (!bucket) continue;

      // A contagem inclui o que está na agenda; o faturamento, não.
      //
      // Um agendamento CONFIRMED é uma promessa: o corte ainda não aconteceu e o
      // dinheiro não entrou. Antes ele entrava na barra de receita, o que inflava
      // o faturamento com dinheiro futuro — e fazia o valor do dia CAIR sozinho
      // quando o cliente não aparecia e o agendamento virava NO_SHOW.
      bucket.bookings += 1;
      if (b.status === 'COMPLETED') {
        bucket.revenue += b.total_amount;
      }
    }

    return Object.values(buckets);
  }
}

export const dashboardService = new DashboardService();
