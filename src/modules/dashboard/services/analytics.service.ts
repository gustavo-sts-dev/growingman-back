import {
  getBrazilianYMD,
  getBrazilianDayOfWeek,
  getBrazilianTimeParts,
  parseBrazilianDate,
} from '../../../shared/utils/timezone';
import {
  IAnalyticsRepository,
  analyticsRepository,
  AnalyticsFilters,
  AnalyticsBooking,
} from '../repositories/analytics.repository';
import { AnalyticsQueryInput } from '../schemas/analytics.schema';

/**
 * Regra de negócio da PÁGINA DE ANÁLISE.
 *
 * SRP: resolve o período no fuso da barbearia, faz o bucketing e deriva as
 * taxas. As consultas agregadas vivem em `IAnalyticsRepository` (DIP).
 *
 * Um único endpoint devolve tudo de uma vez, e não um por gráfico. Os cortes
 * partem do mesmo conjunto de agendamentos; quebrar em oito rotas faria a tela
 * disparar oito consultas quase idênticas a cada troca de filtro — e abriria a
 * chance de dois gráficos exibirem períodos diferentes por causa de uma resposta
 * atrasada.
 */

/** Receita = concluído. Confirmado é promessa, não dinheiro. */
const isReceita = (b: AnalyticsBooking) => b.status === 'COMPLETED';

const DIAS_SEMANA = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

export class AnalyticsService {
  constructor(private readonly repo: IAnalyticsRepository = analyticsRepository) {}

  async getAnalytics(tenantId: string, query: AnalyticsQueryInput) {
    const start = parseBrazilianDate(query.from);
    // Fim do dia: `parseBrazilianDate` devolve meia-noite, então um período de
    // um dia só não pegaria nenhum atendimento sem este ajuste.
    const end = new Date(parseBrazilianDate(query.to).getTime() + 86_400_000 - 1);

    const filters: AnalyticsFilters = {
      start,
      end,
      barberUserId: query.barberId,
      serviceId: query.serviceId,
    };

    const [bookings, byBarber, byService, clientesAntigos] = await Promise.all([
      this.repo.findBookings(tenantId, filters),
      this.repo.revenueByBarber(tenantId, filters),
      this.repo.revenueByService(tenantId, filters),
      this.repo.clientIdsBefore(tenantId, start),
    ]);

    return {
      period: { from: query.from, to: query.to },
      summary: this.resumo(bookings),
      series: this.serieDiaria(bookings, query.from, query.to),
      byBarber,
      byService,
      peakHours: this.horariosDePico(bookings),
      peakWeekdays: this.diasDaSemana(bookings),
      clients: this.novosVsRecorrentes(bookings, clientesAntigos),
    };
  }

  /** Números do topo da página. */
  private resumo(bookings: AnalyticsBooking[]) {
    const concluidos = bookings.filter(isReceita);
    const revenue = Number(
      concluidos.reduce((s, b) => s + b.total_amount, 0).toFixed(2),
    );

    const cancelled = bookings.filter((b) => b.status === 'CANCELLED').length;
    const noShow = bookings.filter((b) => b.status === 'NO_SHOW').length;

    return {
      revenue,
      completed: concluidos.length,
      /** Agendamentos que existiram na agenda, em qualquer desfecho. */
      total: bookings.length,
      cancelled,
      noShow,
      /**
       * Ticket médio sobre os CONCLUÍDOS. Dividir pelo total afundaria o número
       * de quem cancela muito, misturando duas informações diferentes num
       * indicador só.
       */
      averageTicket: concluidos.length
        ? Number((revenue / concluidos.length).toFixed(2))
        : 0,
      cancellationRate: taxa(cancelled, bookings.length),
      noShowRate: taxa(noShow, bookings.length),
    };
  }

  /**
   * Série diária.
   *
   * Todos os dias do período aparecem, inclusive os vazios: um gráfico que pula
   * os dias sem movimento comprime o eixo e faz uma segunda-feira morta parecer
   * que não existiu.
   */
  private serieDiaria(bookings: AnalyticsBooking[], from: string, to: string) {
    const buckets = new Map<string, { date: string; revenue: number; bookings: number }>();

    const inicio = parseBrazilianDate(from);
    const fim = parseBrazilianDate(to);
    for (let d = inicio; d <= fim; d = new Date(d.getTime() + 86_400_000)) {
      const ymd = getBrazilianYMD(d);
      buckets.set(ymd, { date: ymd, revenue: 0, bookings: 0 });
    }

    for (const b of bookings) {
      const bucket = buckets.get(getBrazilianYMD(b.start_time));
      if (!bucket) continue;

      bucket.bookings += 1;
      if (isReceita(b)) {
        bucket.revenue = Number((bucket.revenue + b.total_amount).toFixed(2));
      }
    }

    return [...buckets.values()];
  }

  /**
   * Distribuição por hora do dia (0–23).
   *
   * Conta agendamentos, não receita: a pergunta que este gráfico responde é
   * "quando a barbearia enche", que serve para escalar equipe. Só as horas com
   * movimento são devolvidas — 24 barras, metade zeradas de madrugada, dizem
   * menos do que as que têm gente.
   */
  private horariosDePico(bookings: AnalyticsBooking[]) {
    const horas = new Map<number, number>();

    for (const b of bookings) {
      const { hours } = getBrazilianTimeParts(b.start_time);
      horas.set(hours, (horas.get(hours) ?? 0) + 1);
    }

    return [...horas.entries()]
      .map(([hour, count]) => ({ hour, count }))
      .sort((a, b) => a.hour - b.hour);
  }

  /** Movimento por dia da semana. Domingo = 0, para casar com `Date.getDay()`. */
  private diasDaSemana(bookings: AnalyticsBooking[]) {
    const dias = new Map<number, number>();

    for (const b of bookings) {
      const dow = getBrazilianDayOfWeek(b.start_time);
      dias.set(dow, (dias.get(dow) ?? 0) + 1);
    }

    return DIAS_SEMANA.map((label, weekday) => ({
      weekday,
      label,
      count: dias.get(weekday) ?? 0,
    }));
  }

  /**
   * Clientes novos × recorrentes no período.
   *
   * "Recorrente" é quem já tinha atendimento concluído ANTES do início do
   * período — não quem repetiu dentro dele. A diferença importa: pela segunda
   * definição, um cliente fiel de anos apareceria como "novo" só por ter vindo
   * uma vez no mês consultado.
   *
   * Agendamento sem `client_id` (encaixe feito no balcão) não entra: não há
   * pessoa identificada para classificar.
   */
  private novosVsRecorrentes(bookings: AnalyticsBooking[], antigos: Set<string>) {
    const noPeriodo = new Set(
      bookings.filter(isReceita).map((b) => b.client_id).filter((id): id is string => !!id),
    );

    let novos = 0;
    let recorrentes = 0;
    for (const id of noPeriodo) {
      if (antigos.has(id)) recorrentes += 1;
      else novos += 1;
    }

    return { new: novos, returning: recorrentes };
  }
}

/** Percentual com uma casa. Denominador zero devolve 0, não NaN. */
function taxa(parte: number, total: number): number {
  return total > 0 ? Number(((parte / total) * 100).toFixed(1)) : 0;
}

export const analyticsService = new AnalyticsService();
