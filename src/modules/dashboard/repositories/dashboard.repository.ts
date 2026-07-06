import { prisma } from '../../../shared/plugins/prisma';

/** Janela temporal [start, end] já resolvida no fuso correto pela camada de serviço. */
export interface DateWindow {
  start: Date;
  end: Date;
}

/** Um agendamento reduzido às colunas usadas na série de faturamento. */
export interface SeriesBooking {
  start_time: Date;
  total_amount: number;
}

/**
 * ABSTRAÇÃO de acesso a dados do DASHBOARD (DIP). Só consultas agregadas; a
 * lógica de fuso/janela e o bucketing vivem no serviço. `barberId` opcional
 * restringe às métricas de um barbeiro específico.
 */
export interface IDashboardRepository {
  countBookings(tenantId: string, window: DateWindow, barberId?: string): Promise<number>;
  sumRevenue(tenantId: string, window: DateWindow, barberId?: string): Promise<number>;
  countNewCustomers(tenantId: string, window: DateWindow): Promise<number>;
  findSeriesBookings(tenantId: string, window: DateWindow, barberId?: string): Promise<SeriesBooking[]>;
}

const byBarber = (barberId?: string) =>
  barberId ? { items: { some: { barber_profile: { user_id: barberId } } } } : {};

export class PrismaDashboardRepository implements IDashboardRepository {
  async countBookings(tenantId: string, window: DateWindow, barberId?: string): Promise<number> {
    return prisma.booking.count({
      where: {
        tenant_id: tenantId,
        start_time: { gte: window.start, lte: window.end },
        status: { notIn: ['CANCELLED'] },
        ...byBarber(barberId),
      },
    });
  }

  async sumRevenue(tenantId: string, window: DateWindow, barberId?: string): Promise<number> {
    const agg = await prisma.booking.aggregate({
      _sum: { total_amount: true },
      where: {
        tenant_id: tenantId,
        start_time: { gte: window.start, lte: window.end },
        status: { in: ['CONFIRMED', 'COMPLETED'] },
        ...byBarber(barberId),
      },
    });
    return Number(agg._sum.total_amount || 0);
  }

  async countNewCustomers(tenantId: string, window: DateWindow): Promise<number> {
    return prisma.user.count({
      where: {
        tenant_id: tenantId,
        role: 'CLIENT',
        created_at: { gte: window.start, lte: window.end },
      },
    });
  }

  async findSeriesBookings(tenantId: string, window: DateWindow, barberId?: string): Promise<SeriesBooking[]> {
    const rows = await prisma.booking.findMany({
      where: {
        tenant_id: tenantId,
        start_time: { gte: window.start, lte: window.end },
        status: { in: ['CONFIRMED', 'COMPLETED'] },
        ...byBarber(barberId),
      },
      select: { start_time: true, total_amount: true },
    });
    return rows.map((r) => ({ start_time: r.start_time, total_amount: Number(r.total_amount || 0) }));
  }
}

export const dashboardRepository = new PrismaDashboardRepository();
