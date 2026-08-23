import { describe, it, expect, beforeEach } from 'vitest';
import { AnalyticsService } from './analytics.service';
import {
  IAnalyticsRepository,
  AnalyticsFilters,
  AnalyticsBooking,
  AggregateRow,
} from '../repositories/analytics.repository';

class FakeAnalyticsRepository implements IAnalyticsRepository {
  bookings: AnalyticsBooking[] = [];
  barbers: AggregateRow[] = [];
  services: AggregateRow[] = [];
  antigos = new Set<string>();
  filtrosRecebidos: AnalyticsFilters[] = [];

  async findBookings(_t: string, f: AnalyticsFilters) {
    this.filtrosRecebidos.push(f);
    return this.bookings;
  }
  async revenueByBarber() {
    return this.barbers;
  }
  async revenueByService() {
    return this.services;
  }
  async clientIdsBefore() {
    return this.antigos;
  }
}

/** Agendamento no fuso BR, para não depender do fuso do processo. */
const ag = (
  iso: string,
  total: number,
  status: AnalyticsBooking['status'],
  client_id: string | null = null,
): AnalyticsBooking => ({
  start_time: new Date(iso),
  total_amount: total,
  status,
  client_id,
});

describe('AnalyticsService (repositório em memória — sem Prisma)', () => {
  let repo: FakeAnalyticsRepository;
  let service: AnalyticsService;

  beforeEach(() => {
    repo = new FakeAnalyticsRepository();
    service = new AnalyticsService(repo);
  });

  const periodo = { from: '2026-03-01', to: '2026-03-03' };

  describe('resumo', () => {
    it('receita conta só o CONCLUÍDO', async () => {
      repo.bookings = [
        ag('2026-03-01T13:00:00-03:00', 100, 'COMPLETED'),
        ag('2026-03-01T15:00:00-03:00', 999, 'CONFIRMED'),
        ag('2026-03-02T10:00:00-03:00', 888, 'CANCELLED'),
        ag('2026-03-02T11:00:00-03:00', 777, 'NO_SHOW'),
      ];

      const r = await service.getAnalytics('t1', periodo);

      expect(r.summary.revenue).toBe(100);
      expect(r.summary.completed).toBe(1);
      // Mas os quatro existiram na agenda.
      expect(r.summary.total).toBe(4);
    });

    it('ticket médio divide pelos CONCLUÍDOS, não pelo total', async () => {
      // Dividir pelo total afundaria o número de quem cancela muito, misturando
      // duas informações diferentes num indicador só.
      repo.bookings = [
        ag('2026-03-01T13:00:00-03:00', 100, 'COMPLETED'),
        ag('2026-03-01T14:00:00-03:00', 200, 'COMPLETED'),
        ag('2026-03-01T15:00:00-03:00', 0, 'CANCELLED'),
        ag('2026-03-01T16:00:00-03:00', 0, 'CANCELLED'),
      ];

      const r = await service.getAnalytics('t1', periodo);

      expect(r.summary.averageTicket).toBe(150);
    });

    it('taxas de cancelamento e no-show sobre o total agendado', async () => {
      repo.bookings = [
        ag('2026-03-01T13:00:00-03:00', 100, 'COMPLETED'),
        ag('2026-03-01T14:00:00-03:00', 0, 'CANCELLED'),
        ag('2026-03-01T15:00:00-03:00', 0, 'NO_SHOW'),
        ag('2026-03-01T16:00:00-03:00', 100, 'COMPLETED'),
      ];

      const r = await service.getAnalytics('t1', periodo);

      expect(r.summary.cancellationRate).toBe(25);
      expect(r.summary.noShowRate).toBe(25);
    });

    it('período sem movimento devolve zeros, não NaN', async () => {
      const r = await service.getAnalytics('t1', periodo);

      expect(r.summary).toMatchObject({
        revenue: 0,
        averageTicket: 0,
        cancellationRate: 0,
        noShowRate: 0,
      });
    });
  });

  describe('série diária', () => {
    it('inclui os dias vazios do período', async () => {
      // Um gráfico que pula dias sem movimento comprime o eixo e faz uma
      // segunda-feira morta parecer que não existiu.
      repo.bookings = [ag('2026-03-02T13:00:00-03:00', 100, 'COMPLETED')];

      const r = await service.getAnalytics('t1', periodo);

      expect(r.series.map((d) => d.date)).toEqual([
        '2026-03-01',
        '2026-03-02',
        '2026-03-03',
      ]);
      expect(r.series[0]).toEqual({ date: '2026-03-01', revenue: 0, bookings: 0 });
    });

    it('confirmado conta como agendamento mas não como receita', async () => {
      repo.bookings = [
        ag('2026-03-01T13:00:00-03:00', 100, 'COMPLETED'),
        ag('2026-03-01T14:00:00-03:00', 500, 'CONFIRMED'),
      ];

      const r = await service.getAnalytics('t1', periodo);
      const dia = r.series.find((d) => d.date === '2026-03-01')!;

      expect(dia).toEqual({ date: '2026-03-01', revenue: 100, bookings: 2 });
    });

    it('um único dia funciona (fim do período é 23:59, não meia-noite)', async () => {
      // Sem o ajuste de fim de dia, um período de um dia só não pegaria nada.
      repo.bookings = [ag('2026-03-01T20:00:00-03:00', 80, 'COMPLETED')];

      const r = await service.getAnalytics('t1', { from: '2026-03-01', to: '2026-03-01' });

      expect(r.series).toHaveLength(1);
      expect(r.series[0].revenue).toBe(80);
      const f = repo.filtrosRecebidos[0];
      expect(f.end.getTime() - f.start.getTime()).toBe(86_400_000 - 1);
    });
  });

  describe('horários de pico', () => {
    it('agrupa por hora BR e só devolve horas com movimento', async () => {
      repo.bookings = [
        ag('2026-03-01T09:00:00-03:00', 50, 'COMPLETED'),
        ag('2026-03-01T09:30:00-03:00', 50, 'COMPLETED'),
        ag('2026-03-02T14:00:00-03:00', 50, 'CANCELLED'),
      ];

      const r = await service.getAnalytics('t1', periodo);

      // Conta agendamentos (não receita): a pergunta é "quando enche".
      expect(r.peakHours).toEqual([
        { hour: 9, count: 2 },
        { hour: 14, count: 1 },
      ]);
    });

    it('usa o fuso da barbearia, não o do servidor', async () => {
      // 23:00 UTC de 01/03 é 20:00 BR do mesmo dia. Com o fuso errado, cairia
      // na hora 23 e possivelmente no dia seguinte.
      repo.bookings = [ag('2026-03-01T23:00:00Z', 50, 'COMPLETED')];

      const r = await service.getAnalytics('t1', periodo);

      expect(r.peakHours).toEqual([{ hour: 20, count: 1 }]);
      expect(r.series.find((d) => d.date === '2026-03-01')!.bookings).toBe(1);
    });
  });

  describe('dias da semana', () => {
    it('devolve os 7 dias, mesmo os zerados', async () => {
      // 2026-03-02 é uma segunda-feira.
      repo.bookings = [ag('2026-03-02T10:00:00-03:00', 50, 'COMPLETED')];

      const r = await service.getAnalytics('t1', periodo);

      expect(r.peakWeekdays).toHaveLength(7);
      expect(r.peakWeekdays[1]).toEqual({ weekday: 1, label: 'Seg', count: 1 });
      expect(r.peakWeekdays[0].count).toBe(0);
    });
  });

  describe('clientes novos × recorrentes', () => {
    it('recorrente é quem já vinha ANTES do período', async () => {
      // Pela definição errada ("repetiu dentro do período"), um cliente fiel de
      // anos apareceria como novo só por ter vindo uma vez no mês consultado.
      repo.antigos = new Set(['fiel']);
      repo.bookings = [
        ag('2026-03-01T10:00:00-03:00', 50, 'COMPLETED', 'fiel'),
        ag('2026-03-02T10:00:00-03:00', 50, 'COMPLETED', 'novato'),
      ];

      const r = await service.getAnalytics('t1', periodo);

      expect(r.clients).toEqual({ new: 1, returning: 1 });
    });

    it('mesmo cliente com vários cortes conta uma vez só', async () => {
      repo.bookings = [
        ag('2026-03-01T10:00:00-03:00', 50, 'COMPLETED', 'ana'),
        ag('2026-03-02T10:00:00-03:00', 50, 'COMPLETED', 'ana'),
        ag('2026-03-03T10:00:00-03:00', 50, 'COMPLETED', 'ana'),
      ];

      const r = await service.getAnalytics('t1', periodo);

      expect(r.clients).toEqual({ new: 1, returning: 0 });
    });

    it('encaixe de balcão (sem cliente) não entra na conta', async () => {
      repo.bookings = [ag('2026-03-01T10:00:00-03:00', 50, 'COMPLETED', null)];

      const r = await service.getAnalytics('t1', periodo);

      expect(r.clients).toEqual({ new: 0, returning: 0 });
    });
  });

  it('repassa os filtros de profissional e serviço ao repositório', async () => {
    await service.getAnalytics('t1', {
      ...periodo,
      barberId: 'barbeiro-1',
      serviceId: 'servico-1',
    });

    expect(repo.filtrosRecebidos[0]).toMatchObject({
      barberUserId: 'barbeiro-1',
      serviceId: 'servico-1',
    });
  });
});
