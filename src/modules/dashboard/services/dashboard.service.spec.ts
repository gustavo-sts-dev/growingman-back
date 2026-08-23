import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DashboardService } from './dashboard.service';
import {
  IDashboardRepository,
  DateWindow,
  SeriesBooking,
} from '../repositories/dashboard.repository';

class FakeDashboardRepository implements IDashboardRepository {
  bookingsCount = 0;
  revenue = 0;
  newCustomers = 0;
  series: SeriesBooking[] = [];
  windows: DateWindow[] = [];

  async countBookings(_t: string, w: DateWindow): Promise<number> {
    this.windows.push(w);
    return this.bookingsCount;
  }
  async sumRevenue(): Promise<number> {
    return this.revenue;
  }
  async countNewCustomers(): Promise<number> {
    return this.newCustomers;
  }
  async findSeriesBookings(_t: string, w: DateWindow): Promise<SeriesBooking[]> {
    this.windows.push(w);
    return this.series;
  }
}

describe('DashboardService (repositório em memória — sem Prisma)', () => {
  let repo: FakeDashboardRepository;
  let service: DashboardService;

  beforeEach(() => {
    repo = new FakeDashboardRepository();
    service = new DashboardService(repo);
    vi.useFakeTimers();
    // 15:00 BR de 2026-03-10 → "hoje" BR bem definido.
    vi.setSystemTime(new Date('2026-03-10T18:00:00.000Z'));
  });

  afterEach(() => vi.useRealTimers());

  it('getOverviewStats compõe as 3 métricas do repositório', async () => {
    repo.bookingsCount = 7;
    repo.revenue = 350;
    repo.newCustomers = 2;
    const result = await service.getOverviewStats('t1');
    expect(result).toEqual({ revenueToday: 350, bookingsToday: 7, newCustomersToday: 2 });
  });

  it('getRevenueSeries devolve N dias e agrupa faturamento/agendamentos por dia BR', async () => {
    // Dois bookings no dia de hoje (2026-03-10 BR), um no dia anterior.
    repo.series = [
      { start_time: new Date('2026-03-10T13:00:00.000-03:00'), total_amount: 100, status: 'COMPLETED' },
      { start_time: new Date('2026-03-10T16:00:00.000-03:00'), total_amount: 50, status: 'COMPLETED' },
      { start_time: new Date('2026-03-09T10:00:00.000-03:00'), total_amount: 80, status: 'COMPLETED' },
    ];
    const series = await service.getRevenueSeries('t1', 7);

    expect(series).toHaveLength(7);
    const today = series.find((d) => d.date === '2026-03-10')!;
    const yesterday = series.find((d) => d.date === '2026-03-09')!;
    expect(today).toEqual({ date: '2026-03-10', revenue: 150, bookings: 2 });
    expect(yesterday).toEqual({ date: '2026-03-09', revenue: 80, bookings: 1 });
    // Dias sem movimento ficam zerados.
    const empty = series.find((d) => d.date === '2026-03-07')!;
    expect(empty).toEqual({ date: '2026-03-07', revenue: 0, bookings: 0 });
  });

  it('CONFIRMED conta como agendamento, mas NÃO como receita', async () => {
    // Um agendamento confirmado é uma promessa: o corte ainda não aconteceu e o
    // dinheiro não entrou. Somá-lo inflava o faturamento com receita futura.
    repo.series = [
      { start_time: new Date('2026-03-10T13:00:00.000-03:00'), total_amount: 100, status: 'COMPLETED' },
      { start_time: new Date('2026-03-10T16:00:00.000-03:00'), total_amount: 50, status: 'CONFIRMED' },
    ];

    const series = await service.getRevenueSeries('t1', 7);
    const hoje = series.find((d) => d.date === '2026-03-10')!;

    expect(hoje.revenue).toBe(100);
    // A barra some da receita, mas o dia continua mostrando os 2 agendamentos.
    expect(hoje.bookings).toBe(2);
  });

  it('dia só com agendamentos confirmados aparece com receita zero', async () => {
    repo.series = [
      { start_time: new Date('2026-03-10T13:00:00.000-03:00'), total_amount: 200, status: 'CONFIRMED' },
    ];

    const series = await service.getRevenueSeries('t1', 7);

    expect(series.find((d) => d.date === '2026-03-10')).toEqual({
      date: '2026-03-10',
      revenue: 0,
      bookings: 1,
    });
  });

  it('getRevenueSeries respeita a quantidade de dias pedida', async () => {
    const series = await service.getRevenueSeries('t1', 3);
    expect(series).toHaveLength(3);
    expect(series.map((d) => d.date)).toEqual(['2026-03-08', '2026-03-09', '2026-03-10']);
  });
});
