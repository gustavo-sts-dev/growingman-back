import { BookingStatus } from '@prisma/client';
import { prisma } from '../../../shared/plugins/prisma';

/**
 * ABSTRAÇÃO de acesso a dados da PÁGINA DE ANÁLISE (DIP).
 *
 * Só leitura agregada. A resolução do período no fuso da barbearia, o bucketing
 * e as taxas derivadas vivem no serviço — aqui é apenas o SQL.
 *
 * Separado de `IDashboardRepository` de propósito: aquele serve à visão geral
 * (hoje, 7 dias, sem recorte), esta responde a um período arbitrário com filtro
 * de profissional e serviço. Juntar os dois deixaria toda consulta da home
 * carregando parâmetros que ela nunca usa.
 */

export interface AnalyticsFilters {
  start: Date;
  end: Date;
  /** Id do USUÁRIO do profissional (não o do perfil). */
  barberUserId?: string;
  serviceId?: string;
}

/** Um agendamento reduzido ao que os gráficos precisam. */
export interface AnalyticsBooking {
  start_time: Date;
  total_amount: number;
  status: BookingStatus;
  client_id: string | null;
}

export interface AggregateRow {
  id: string;
  name: string;
  revenue: number;
  count: number;
}

export interface IAnalyticsRepository {
  findBookings(tenantId: string, f: AnalyticsFilters): Promise<AnalyticsBooking[]>;
  revenueByBarber(tenantId: string, f: AnalyticsFilters): Promise<AggregateRow[]>;
  revenueByService(tenantId: string, f: AnalyticsFilters): Promise<AggregateRow[]>;
  /** Clientes com agendamento concluído ANTES do período — base de "recorrente". */
  clientIdsBefore(tenantId: string, before: Date): Promise<Set<string>>;
}

/**
 * O que conta como receita.
 *
 * Só `COMPLETED`, igual ao resto do dashboard. Um agendamento confirmado é uma
 * promessa: o corte não aconteceu e o dinheiro não entrou.
 */
const RECEITA: BookingStatus = 'COMPLETED';

/**
 * Statuses que representam um agendamento REAL na agenda.
 *
 * `PENDING_PAYMENT` fica de fora: é carrinho abandonado, não compromisso — e
 * infla a taxa de cancelamento com gente que nunca chegou a agendar.
 */
const AGENDADOS: BookingStatus[] = ['CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'];

/**
 * Os filtros de profissional e serviço atuam sobre os ITENS do agendamento.
 *
 * Um agendamento pode ter até 3 serviços, possivelmente com profissionais
 * diferentes. `some` é o recorte correto: "agendamentos que envolvem este
 * profissional", e não "agendamentos inteiramente dele".
 */
const itemFilter = (f: AnalyticsFilters) => {
  const some: Record<string, unknown> = {};
  if (f.barberUserId) some.barber_profile = { user_id: f.barberUserId };
  if (f.serviceId) some.catalog_item_id = f.serviceId;
  return Object.keys(some).length ? { items: { some } } : {};
};

export class PrismaAnalyticsRepository implements IAnalyticsRepository {
  async findBookings(tenantId: string, f: AnalyticsFilters): Promise<AnalyticsBooking[]> {
    const rows = await prisma.booking.findMany({
      where: {
        tenant_id: tenantId,
        start_time: { gte: f.start, lte: f.end },
        status: { in: AGENDADOS },
        ...itemFilter(f),
      },
      select: {
        start_time: true,
        total_amount: true,
        status: true,
        client_id: true,
      },
    });

    return rows.map((r) => ({
      start_time: r.start_time,
      total_amount: Number(r.total_amount || 0),
      status: r.status,
      client_id: r.client_id,
    }));
  }

  /**
   * Receita por profissional.
   *
   * Soma `price_charged` do ITEM, não `total_amount` do agendamento: num
   * agendamento com dois profissionais, o total pertence aos dois e atribuí-lo
   * inteiro a cada um duplicaria o faturamento da barbearia.
   */
  async revenueByBarber(tenantId: string, f: AnalyticsFilters): Promise<AggregateRow[]> {
    const items = await prisma.bookingItem.findMany({
      where: {
        tenant_id: tenantId,
        booking: { start_time: { gte: f.start, lte: f.end }, status: RECEITA },
        ...(f.barberUserId ? { barber_profile: { user_id: f.barberUserId } } : {}),
        ...(f.serviceId ? { catalog_item_id: f.serviceId } : {}),
      },
      select: {
        price_charged: true,
        barber_profile: { select: { user_id: true, user: { select: { name: true } } } },
      },
    });

    return agrupar(
      items.map((i) => ({
        id: i.barber_profile.user_id,
        name: i.barber_profile.user?.name ?? 'Sem nome',
        value: Number(i.price_charged || 0),
      })),
    );
  }

  async revenueByService(tenantId: string, f: AnalyticsFilters): Promise<AggregateRow[]> {
    const items = await prisma.bookingItem.findMany({
      where: {
        tenant_id: tenantId,
        booking: { start_time: { gte: f.start, lte: f.end }, status: RECEITA },
        ...(f.barberUserId ? { barber_profile: { user_id: f.barberUserId } } : {}),
        ...(f.serviceId ? { catalog_item_id: f.serviceId } : {}),
      },
      select: {
        price_charged: true,
        catalog_item_id: true,
        catalog_item: { select: { name: true } },
      },
    });

    return agrupar(
      items.map((i) => ({
        id: i.catalog_item_id,
        name: i.catalog_item?.name ?? 'Sem nome',
        value: Number(i.price_charged || 0),
      })),
    );
  }

  async clientIdsBefore(tenantId: string, before: Date): Promise<Set<string>> {
    const rows = await prisma.booking.findMany({
      where: {
        tenant_id: tenantId,
        start_time: { lt: before },
        status: RECEITA,
        client_id: { not: null },
      },
      select: { client_id: true },
      distinct: ['client_id'],
    });

    return new Set(rows.map((r) => r.client_id as string));
  }
}

/** Soma por id e ordena do maior para o menor — a ordem que o ranking exibe. */
function agrupar(linhas: Array<{ id: string; name: string; value: number }>): AggregateRow[] {
  const mapa = new Map<string, AggregateRow>();

  for (const l of linhas) {
    const atual = mapa.get(l.id) ?? { id: l.id, name: l.name, revenue: 0, count: 0 };
    atual.revenue = Number((atual.revenue + l.value).toFixed(2));
    atual.count += 1;
    mapa.set(l.id, atual);
  }

  return [...mapa.values()].sort((a, b) => b.revenue - a.revenue);
}

export const analyticsRepository = new PrismaAnalyticsRepository();
