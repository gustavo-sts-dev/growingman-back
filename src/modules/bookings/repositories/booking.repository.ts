import { Booking, BookingStatus, Prisma } from '@prisma/client';
import { prisma, ExtendedPrismaClient } from '../../../shared/plugins/prisma';
import { getBrazilianDayStart, getBrazilianDayEnd } from '../../../shared/utils/timezone';
import type { BusinessHours } from '../utils/availability-grid';

// ── Tipos de consulta/escrita (linguagem de domínio, sem Prisma no contrato) ──

export interface BookingListFilters {
  status?: string;
  barberId?: string;
  date?: string;
  page?: number;
  limit?: number;
}

/** Include padrão de um booking "completo" (cliente + itens + serviço + barbeiro). */
const BOOKING_FULL_INCLUDE = {
  client: true,
  items: {
    include: {
      catalog_item: true,
      barber_profile: { include: { user: true } },
    },
  },
} as const;

export type BookingWithRelations = Prisma.BookingGetPayload<{ include: typeof BOOKING_FULL_INCLUDE }>;

/** Item de agendamento do dia usado para calcular ocupação (com nome do cliente). */
export interface BusyBookingItem {
  startTime: Date;
  endTime: Date;
  clientName: string | null;
}

export interface FoundService {
  id: string;
  name: string;
  basePrice: Prisma.Decimal;
  durationMinutes: number;
}

export interface FoundBarber {
  id: string;
  name: string;
  barberProfileId: string;
  defaultCommissionRate: number;
}

export interface FoundClient {
  id: string;
  email: string | null;
}

export interface CreateBookingParams {
  tenantId: string;
  clientId: string;
  startTime: Date;
  endTime: Date;
  totalAmount: Prisma.Decimal;
  notes: string | null;
  serviceId: string;
  barberProfileId: string;
  priceCharged: Prisma.Decimal;
  commissionRate: number;
}

/**
 * ABSTRAÇÃO de acesso a dados de AGENDAMENTOS (DIP). Encapsula inclusive a
 * atomicidade: `createBookingWithConflictCheck` roda a $transaction e chama o
 * `recheck` do serviço DENTRO dela (o serviço injeta a regra de conflito sem
 * conhecer Prisma/tx). Assim a regra de negócio fica no serviço e a transação,
 * no repositório.
 */
export interface IBookingRepository {
  findManyPaginated(
    tenantId: string,
    filters: BookingListFilters,
  ): Promise<{ bookings: BookingWithRelations[]; total: number; page: number; limit: number }>;
  findByIdFull(id: string, tenantId: string): Promise<BookingWithRelations | null>;
  findByIdBasic(id: string, tenantId: string): Promise<Booking | null>;

  findServiceById(serviceId: string, tenantId: string): Promise<FoundService | null>;
  findBarberById(barberId: string, tenantId: string): Promise<FoundBarber | null>;
  findClientByPhone(phone: string, tenantId: string): Promise<FoundClient | null>;
  createClient(tenantId: string, name: string, phone: string): Promise<FoundClient>;

  getServiceDurationById(serviceId: string, tenantId?: string): Promise<number | null>;
  getBarberProfileIdByUser(barberUserId: string, tenantId?: string): Promise<string | null>;
  getBusinessHoursByBarber(barberUserId: string): Promise<BusinessHours | null>;

  /**
   * Itens ocupados do barbeiro no dia (bookings ativos). `tx` opcional permite o
   * recheck dentro da transação de criação.
   */
  findBusyBookingItems(barberProfileId: string, dayAnchor: Date, tx?: BookingTx): Promise<BusyBookingItem[]>;

  /**
   * Cria o booking dentro de uma $transaction, executando `recheck(tx)` (regra de
   * conflito do serviço) imediatamente antes do insert. `recheck` deve lançar se
   * houver conflito. Retorna o booking completo.
   */
  createBookingWithConflictCheck(
    params: CreateBookingParams,
    recheck: (tx: BookingTx) => Promise<void>,
  ): Promise<BookingWithRelations>;

  updateStatus(id: string, status: BookingStatus): Promise<Booking>;
  /** NO_SHOW: muda status e incrementa no_show_count do cliente, atomicamente. */
  markNoShow(id: string, clientId: string | null): Promise<Booking>;

  /** Credencial MP do tenant (null se não configurada) — para o PIX do payNow. */
  getTenantMpAccessToken(tenantId: string): Promise<string | null>;
  /** Política de antecedência de cancelamento do tenant (horas). */
  getTenantCancellationPolicyHours(tenantId: string): Promise<number | null>;
  /** Persiste o Payment PENDING ligado ao booking (conciliação do PIX). */
  createPendingPayment(params: CreatePendingPaymentParams): Promise<void>;
}

export interface CreatePendingPaymentParams {
  tenantId: string;
  bookingId: string;
  gatewayTransactionId: string;
  amount: Prisma.Decimal;
}

/**
 * Handle transacional mínimo que o serviço passa ao recheck. Derivado do CLIENT
 * ESTENDIDO (o projeto usa prisma.$extends), pois o `tx` da $transaction herda a
 * extensão — o `Prisma.TransactionClient` cru tem assinaturas incompatíveis.
 * Expõe só `bookingItem` (única coleção lida no recheck).
 */
export type BookingTx = Pick<ExtendedPrismaClient, 'bookingItem'>;

export class PrismaBookingRepository implements IBookingRepository {
  private buildWhere(tenantId: string, filters: BookingListFilters): Prisma.BookingWhereInput {
    const where: Prisma.BookingWhereInput = { tenant_id: tenantId };
    if (filters.status) {
      where.status =
        filters.status === 'pending'
          ? 'PENDING_PAYMENT'
          : (filters.status.toUpperCase() as BookingStatus);
    }
    if (filters.barberId) {
      where.items = { some: { barber_profile: { user_id: filters.barberId } } };
    }
    if (filters.date) {
      const anchor = new Date(`${filters.date}T12:00:00.000-03:00`);
      where.start_time = { gte: getBrazilianDayStart(anchor), lte: getBrazilianDayEnd(anchor) };
    }
    return where;
  }

  async findManyPaginated(tenantId: string, filters: BookingListFilters) {
    const where = this.buildWhere(tenantId, filters);
    const page = Number(filters.page) > 0 ? Number(filters.page) : 1;
    const limit = Number(filters.limit) > 0 ? Number(filters.limit) : 20;

    const [bookings, total] = await Promise.all([
      prisma.booking.findMany({
        where,
        include: BOOKING_FULL_INCLUDE,
        orderBy: { start_time: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.booking.count({ where }),
    ]);

    return { bookings, total, page, limit };
  }

  async findByIdFull(id: string, tenantId: string): Promise<BookingWithRelations | null> {
    return prisma.booking.findFirst({ where: { id, tenant_id: tenantId }, include: BOOKING_FULL_INCLUDE });
  }

  async findByIdBasic(id: string, tenantId: string): Promise<Booking | null> {
    return prisma.booking.findFirst({ where: { id, tenant_id: tenantId } });
  }

  async findServiceById(serviceId: string, tenantId: string): Promise<FoundService | null> {
    const s = await prisma.catalogItem.findFirst({
      where: { id: serviceId, tenant_id: tenantId, type: 'SERVICE' },
    });
    if (!s) return null;
    return {
      id: s.id,
      name: s.name,
      basePrice: s.base_price,
      durationMinutes: s.duration_minutes || 30,
    };
  }

  async findBarberById(barberId: string, tenantId: string): Promise<FoundBarber | null> {
    const barber = await prisma.user.findFirst({
      where: { id: barberId, tenant_id: tenantId, role: 'BARBER' },
      include: { barber_profile: true },
    });
    if (!barber || !barber.barber_profile) return null;
    return {
      id: barber.id,
      name: barber.name,
      barberProfileId: barber.barber_profile.id,
      defaultCommissionRate: Number(barber.barber_profile.default_commission_rate) || 0,
    };
  }

  async findClientByPhone(phone: string, tenantId: string): Promise<FoundClient | null> {
    const c = await prisma.user.findFirst({
      where: { phone, tenant_id: tenantId, role: 'CLIENT' },
    });
    return c ? { id: c.id, email: c.email } : null;
  }

  async createClient(tenantId: string, name: string, phone: string): Promise<FoundClient> {
    const c = await prisma.user.create({
      data: { tenant_id: tenantId, role: 'CLIENT', name, phone, lgpd_consent_at: new Date() },
    });
    return { id: c.id, email: c.email };
  }

  async getServiceDurationById(serviceId: string, tenantId?: string): Promise<number | null> {
    const service = await prisma.catalogItem.findFirst({
      where: { id: serviceId, type: 'SERVICE', ...(tenantId ? { tenant_id: tenantId } : {}) },
    });
    return service ? service.duration_minutes : null;
  }

  async getBarberProfileIdByUser(barberUserId: string, tenantId?: string): Promise<string | null> {
    const barber = await prisma.user.findFirst({
      where: { id: barberUserId, role: 'BARBER', ...(tenantId ? { tenant_id: tenantId } : {}) },
      include: { barber_profile: true },
    });
    return barber?.barber_profile?.id ?? null;
  }

  async getBusinessHoursByBarber(barberUserId: string): Promise<BusinessHours | null> {
    const barber = await prisma.user.findFirst({
      where: { id: barberUserId, role: 'BARBER' },
      select: {
        tenant: {
          select: {
            opening_time: true,
            closing_time: true,
            lunch_start: true,
            lunch_end: true,
            slot_interval_minutes: true,
          },
        },
      },
    });
    return barber?.tenant ?? null;
  }

  async findBusyBookingItems(
    barberProfileId: string,
    dayAnchor: Date,
    tx: BookingTx = prisma,
  ): Promise<BusyBookingItem[]> {
    const startOfDay = getBrazilianDayStart(dayAnchor);
    const endOfDay = getBrazilianDayEnd(dayAnchor);

    const items = await tx.bookingItem.findMany({
      where: {
        barber_profile_id: barberProfileId,
        booking: {
          start_time: { gte: startOfDay, lte: endOfDay },
          status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        },
      },
      include: { booking: { include: { client: true } } },
    });

    return items.map((item) => ({
      startTime: new Date(item.booking.start_time),
      endTime: new Date(item.booking.end_time),
      clientName: item.booking.client?.name ?? null,
    }));
  }

  async createBookingWithConflictCheck(
    params: CreateBookingParams,
    recheck: (tx: BookingTx) => Promise<void>,
  ): Promise<BookingWithRelations> {
    return prisma.$transaction(async (tx) => {
      // Recheck de conflito DENTRO da transação (regra injetada pelo serviço).
      await recheck(tx);

      return tx.booking.create({
        data: {
          tenant_id: params.tenantId,
          client_id: params.clientId,
          start_time: params.startTime,
          end_time: params.endTime,
          status: 'PENDING_PAYMENT',
          total_amount: params.totalAmount,
          notes: params.notes,
          items: {
            create: {
              tenant_id: params.tenantId,
              catalog_item_id: params.serviceId,
              barber_profile_id: params.barberProfileId,
              price_charged: params.priceCharged,
              commission_rate_applied: params.commissionRate,
            },
          },
        },
        include: BOOKING_FULL_INCLUDE,
      });
    });
  }

  async updateStatus(id: string, status: BookingStatus): Promise<Booking> {
    return prisma.booking.update({ where: { id }, data: { status } });
  }

  async markNoShow(id: string, clientId: string | null): Promise<Booking> {
    return prisma.$transaction(async (tx) => {
      const updated = await tx.booking.update({ where: { id }, data: { status: 'NO_SHOW' } });
      if (clientId) {
        await tx.user.update({ where: { id: clientId }, data: { no_show_count: { increment: 1 } } });
      }
      return updated;
    });
  }

  async getTenantMpAccessToken(tenantId: string): Promise<string | null> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { mp_access_token: true },
    });
    return tenant?.mp_access_token ?? null;
  }

  async getTenantCancellationPolicyHours(tenantId: string): Promise<number | null> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { cancellation_policy_hours: true },
    });
    return tenant?.cancellation_policy_hours ?? null;
  }

  async createPendingPayment(params: CreatePendingPaymentParams): Promise<void> {
    await prisma.payment.create({
      data: {
        tenant_id: params.tenantId,
        booking_id: params.bookingId,
        gateway_provider: 'MERCADO_PAGO',
        gateway_transaction_id: params.gatewayTransactionId,
        amount: params.amount,
        payment_method: 'PIX',
        status: 'PENDING',
      },
    });
  }
}

export const bookingRepository = new PrismaBookingRepository();
