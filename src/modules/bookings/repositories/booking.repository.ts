import { Booking, BookingStatus, Prisma } from '@prisma/client';
import { EH_BARBEIRO } from '../../../shared/utils/barber-scope';
import { prisma, prismaBase, ExtendedPrismaClient } from '../../../shared/plugins/prisma';
import { getBrazilianDayStart, getBrazilianDayEnd } from '../../../shared/utils/timezone';
import { mercadoPagoOAuthService } from '../../payments/services/mercadopago-oauth.service';
import { encrypt, decrypt } from '../../../shared/utils/crypto';
import type { TenantSchedule } from '../utils/availability-grid';

/**
 * Por quanto tempo uma reserva não paga (PENDING_PAYMENT) segura o horário.
 * Passado esse prazo sem pagamento aprovado, o slot volta a ficar livre — do
 * contrário, quem desiste no meio do fluxo bloqueia o horário indefinidamente.
 */
const RESERVATION_TTL_MS = 10 * 60 * 1000;

/** Margem para renovar o token do MP antes de expirar (7 dias). */
const MP_TOKEN_REFRESH_MARGIN_MS = 7 * 24 * 60 * 60 * 1000;

/** `id` é uuid no Postgres: consultar com string inválida estoura (P2007). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Tipos de consulta/escrita (linguagem de domínio, sem Prisma no contrato) ──

export interface BookingListFilters {
  status?: string;
  barberId?: string;
  date?: string;
  page?: number;
  limit?: number;
}

/**
 * Campos do cliente que podem sair do servidor.
 *
 * Lista EXPLÍCITA, e não `client: true`. O include booleano devolvia a linha
 * inteira de `User` — inclusive `password_hash` — em toda listagem de agenda.
 * Era hash bcrypt e a rota é autenticada, mas hash de senha não tem por que
 * trafegar: basta um log de resposta, um erro capturado por serviço externo ou
 * um XSS para virar material de ataque offline.
 *
 * Com select explícito, um campo sensível novo em `User` NÃO entra sozinho na
 * resposta — que é a diferença que importa daqui para frente.
 */
const CLIENT_PUBLIC_SELECT = {
  id: true,
  name: true,
  phone: true,
  email: true,
  fidelity_points: true,
  no_show_count: true,
  created_at: true,
} as const;

/** Include padrão de um booking "completo" (cliente + itens + serviço + barbeiro). */
const BOOKING_FULL_INCLUDE = {
  client: { select: CLIENT_PUBLIC_SELECT },
  items: {
    include: {
      catalog_item: true,
      // Mesmo motivo do cliente: `user: true` trazia o hash do barbeiro junto.
      barber_profile: { include: { user: { select: { id: true, name: true } } } },
    },
  },
  // A agenda precisa saber se o corte já foi pago online para não pedir a forma
  // de pagamento no checkout (o webhook do PIX já lançou a receita).
  payments: { select: { status: true } },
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

/** Produto levado junto com o atendimento. */
export interface FoundProduct {
  id: string;
  name: string;
  basePrice: Prisma.Decimal;
  stockQuantity: number;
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
  name: string;
}

export interface CreateBookingParams {
  tenantId: string;
  clientId: string;
  startTime: Date;
  endTime: Date;
  totalAmount: Prisma.Decimal;
  notes: string | null;
  barberProfileId: string;
  commissionRate: number;
  /**
   * Um item por serviço escolhido, mais um por produto levado.
   *
   * `commissionRate` por item porque produto não é serviço prestado: entra a 0%,
   * enquanto o corte usa a taxa do barbeiro.
   */
  items: {
    serviceId: string;
    priceCharged: Prisma.Decimal;
    commissionRate?: number;
  }[];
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
  /** Serviços de um agendamento com mais de um item. Ordem NÃO é garantida. */
  findServicesByIds(serviceIds: string[], tenantId: string): Promise<FoundService[]>;
  /** Produtos ATIVOS do tenant. O estoque volta junto: quem valida é o serviço. */
  findProductsByIds(productIds: string[], tenantId: string): Promise<FoundProduct[]>;
  findBarberById(barberId: string, tenantId: string): Promise<FoundBarber | null>;
  findClientById(clientId: string, tenantId: string): Promise<FoundClient | null>;
  findClientByPhone(phone: string, tenantId: string): Promise<FoundClient | null>;
  createClient(tenantId: string, name: string, phone: string | null): Promise<FoundClient>;
  /** O telefone é a identidade; o nome é corrigível. Mantém o cadastro em dia. */
  updateClientName(clientId: string, name: string): Promise<void>;

  getServiceDurationById(serviceId: string, tenantId?: string): Promise<number | null>;
  getTenantIdByBarberUser(barberUserId: string): Promise<string | null>;
  getBarberProfileIdByUser(barberUserId: string, tenantId?: string): Promise<string | null>;
  getBusinessHoursByBarber(barberUserId: string): Promise<TenantSchedule | null>;
  /** Agendamentos de UM cliente. O filtro por dono é do banco, não da tela. */
  findByClient(clientId: string, tenantId: string): Promise<BookingWithRelations[]>;
  /** Só o dono e o status — o bastante para autorizar um cancelamento. */
  findOwnership(
    bookingId: string,
    tenantId: string,
  ): Promise<{ clientId: string | null; status: BookingStatus; startTime: Date } | null>;
  getScheduleByTenant(tenantId: string): Promise<TenantSchedule | null>;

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

  /**
   * O que pende do agendamento — o bastante para decidir se dá para apagá-lo.
   *
   * `null` quando o id não é deste tenant, que é o mesmo que não existir.
   */
  findDeletionInfo(
    bookingId: string,
    tenantId: string,
  ): Promise<{
    status: BookingStatus;
    depositPaid: number;
    pagamentosLiquidados: number;
    lancamentosNoCaixa: number;
  } | null>;

  /** Apaga o agendamento. O where composto é o recorte por tenant. */
  deleteBooking(bookingId: string, tenantId: string): Promise<boolean>;

  updateStatus(id: string, status: BookingStatus): Promise<Booking>;
  /** NO_SHOW: muda status e incrementa no_show_count do cliente, atomicamente. */
  markNoShow(id: string, clientId: string | null): Promise<Booking>;

  /** Credencial MP do tenant (null se não configurada) — usada no checkout. */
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

  async findProductsByIds(productIds: string[], tenantId: string): Promise<FoundProduct[]> {
    if (productIds.length === 0) return [];

    const rows = await prisma.catalogItem.findMany({
      // `type: 'PRODUCT'` no WHERE, e não só o id: sem isso, mandar o id de um
      // SERVIÇO em `productIds` o venderia como produto — sem reservar horário,
      // sem comissão e descontando de um estoque que serviço nem tem.
      where: { id: { in: productIds }, tenant_id: tenantId, type: 'PRODUCT', is_active: true },
      select: { id: true, name: true, base_price: true, stock_quantity: true },
    });

    return rows.map((p) => ({
      id: p.id,
      name: p.name,
      basePrice: p.base_price,
      stockQuantity: p.stock_quantity,
    }));
  }

  async findServicesByIds(serviceIds: string[], tenantId: string): Promise<FoundService[]> {
    if (serviceIds.length === 0) return [];

    const rows = await prisma.catalogItem.findMany({
      where: { id: { in: serviceIds }, tenant_id: tenantId, type: 'SERVICE' },
    });

    return rows.map((s) => ({
      id: s.id,
      name: s.name,
      basePrice: s.base_price,
      durationMinutes: s.duration_minutes || 30,
    }));
  }

  async findByClient(clientId: string, tenantId: string): Promise<BookingWithRelations[]> {
    return prisma.booking.findMany({
      // `client_id` E `tenant_id` no WHERE: o escopo de dono nunca sai daqui
      // para a tela decidir. Uma listagem que filtra no frontend já entregou
      // os dados de todo mundo antes de esconder.
      where: { client_id: clientId, tenant_id: tenantId },
      include: BOOKING_FULL_INCLUDE,
      // Mais recentes primeiro: o cliente abre a página para ver o próximo corte.
      orderBy: { start_time: 'desc' },
      take: 50,
    });
  }

  async findOwnership(bookingId: string, tenantId: string) {
    const b = await prisma.booking.findFirst({
      where: { id: bookingId, tenant_id: tenantId },
      select: { client_id: true, status: true, start_time: true },
    });
    return b ? { clientId: b.client_id, status: b.status, startTime: b.start_time } : null;
  }

  async findBarberById(barberId: string, tenantId: string): Promise<FoundBarber | null> {
    const barber = await prisma.user.findFirst({
      where: { id: barberId, tenant_id: tenantId, ...EH_BARBEIRO },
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

  /** Cliente escolhido na lista do painel. Escopado ao tenant (isolamento). */
  async findClientById(clientId: string, tenantId: string): Promise<FoundClient | null> {
    if (!UUID_RE.test(clientId)) return null; // `id` é uuid: evita P2007 no Postgres.

    const c = await prisma.user.findFirst({
      where: { id: clientId, tenant_id: tenantId, role: 'CLIENT' },
    });
    return c ? { id: c.id, email: c.email, name: c.name } : null;
  }

  async findClientByPhone(phone: string, tenantId: string): Promise<FoundClient | null> {
    const c = await prisma.user.findFirst({
      where: { phone, tenant_id: tenantId, role: 'CLIENT' },
    });
    return c ? { id: c.id, email: c.email, name: c.name } : null;
  }

  async createClient(
    tenantId: string,
    name: string,
    phone: string | null,
  ): Promise<FoundClient> {
    const c = await prisma.user.create({
      // LGPD: sem `lgpd_consent_at` — ver user.repository.createClient. Agendar
      // é execução de contrato (Art. 7º, V), não consentimento.
      data: { tenant_id: tenantId, role: 'CLIENT', name, phone },
    });
    return { id: c.id, email: c.email, name: c.name };
  }

  async updateClientName(clientId: string, name: string): Promise<void> {
    await prisma.user.update({ where: { id: clientId }, data: { name } });
  }

  async getServiceDurationById(serviceId: string, tenantId?: string): Promise<number | null> {
    const service = await prisma.catalogItem.findFirst({
      where: { id: serviceId, type: 'SERVICE', ...(tenantId ? { tenant_id: tenantId } : {}) },
    });
    return service ? service.duration_minutes : null;
  }

  /**
   * Descobre a QUAL tenant um barbeiro pertence.
   *
   * Global de propósito (`prismaBase`): a rota pública de disponibilidade chega
   * só com o id do barbeiro, sem sessão e sem tenant — é este lookup que revela
   * o tenant. Uma vez descoberto, o controller abre o contexto e todo o resto da
   * consulta passa a ser escopado.
   */
  async getTenantIdByBarberUser(barberUserId: string): Promise<string | null> {
    const barber = await prismaBase.user.findFirst({
      where: { id: barberUserId, ...EH_BARBEIRO },
      select: { tenant_id: true },
    });
    return barber?.tenant_id ?? null;
  }

  async getBarberProfileIdByUser(barberUserId: string, tenantId?: string): Promise<string | null> {
    const barber = await prisma.user.findFirst({
      where: { id: barberUserId, ...EH_BARBEIRO, ...(tenantId ? { tenant_id: tenantId } : {}) },
      include: { barber_profile: true },
    });
    return barber?.barber_profile?.id ?? null;
  }

  async getBusinessHoursByBarber(barberUserId: string): Promise<TenantSchedule | null> {
    const barber = await prisma.user.findFirst({
      where: { id: barberUserId, ...EH_BARBEIRO },
      select: {
        tenant: {
          select: {
            opening_time: true,
            closing_time: true,
            lunch_start: true,
            lunch_end: true,
            slot_interval_minutes: true,
            open_weekdays: true,
            saturday_opening_time: true,
            saturday_closing_time: true,
            saturday_lunch_start: true,
            saturday_lunch_end: true,
          },
        },
      },
    });
    return barber?.tenant ?? null;
  }

  async getScheduleByTenant(tenantId: string): Promise<TenantSchedule | null> {
    return prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        opening_time: true,
        closing_time: true,
        lunch_start: true,
        lunch_end: true,
        slot_interval_minutes: true,
        open_weekdays: true,
        saturday_opening_time: true,
        saturday_closing_time: true,
        saturday_lunch_start: true,
        saturday_lunch_end: true,
      },
    });
  }

  async findBusyBookingItems(
    barberProfileId: string,
    dayAnchor: Date,
    tx: BookingTx = prisma,
  ): Promise<BusyBookingItem[]> {
    const startOfDay = getBrazilianDayStart(dayAnchor);
    const endOfDay = getBrazilianDayEnd(dayAnchor);

    const reservationCutoff = new Date(Date.now() - RESERVATION_TTL_MS);

    const items = await tx.bookingItem.findMany({
      where: {
        barber_profile_id: barberProfileId,
        booking: {
          start_time: { gte: startOfDay, lte: endOfDay },
          status: { notIn: ['CANCELLED', 'NO_SHOW'] },
          // Só expira a reserva de quem escolheu PAGAR ONLINE e não pagou: o PIX
          // gera um Payment PENDING, então `payments: { some: PENDING }` é o que
          // distingue esse caso de quem vai PAGAR NO LOCAL (nenhum Payment) — e
          // este último NUNCA expira: o horário é dele até cancelarem.
          // Passado RESERVATION_TTL_MS sem aprovação, o slot volta a ficar livre.
          NOT: {
            status: 'PENDING_PAYMENT',
            created_at: { lt: reservationCutoff },
            payments: {
              some: { status: 'PENDING' },
              none: { status: 'APPROVED' },
            },
          },
        },
      },
      // Só o nome: esta consulta existe para rótulo de ocupação na grade.
      include: { booking: { include: { client: { select: { name: true } } } } },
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
          status: 'CONFIRMED',
          total_amount: params.totalAmount,
          notes: params.notes,
          items: {
            //  com array: um BookingItem por serviço. A comissão é a
            // mesma para todos (é do barbeiro, não do serviço), mas o preço vai
            // por item — é assim que o checkout consegue ratear comissão
            // corretamente quando há mais de um.
            create: params.items.map((item) => ({
              tenant_id: params.tenantId,
              catalog_item_id: item.serviceId,
              barber_profile_id: params.barberProfileId,
              price_charged: item.priceCharged,
              // `??` e não `||`: produto vem com 0, que é falsy — com `||` ele
              // silenciosamente herdaria a comissão cheia do barbeiro.
              commission_rate_applied: item.commissionRate ?? params.commissionRate,
            })),
          },
        },
        include: BOOKING_FULL_INCLUDE,
      });
    });
  }

  async findDeletionInfo(bookingId: string, tenantId: string) {
    const b = await prisma.booking.findFirst({
      where: { id: bookingId, tenant_id: tenantId },
      select: {
        status: true,
        deposit_paid: true,
        // PENDING e FAILED ficam de fora de propósito: são tentativas de
        // pagamento abandonadas, não dinheiro que mudou de mãos. Apagá-las
        // junto com o agendamento não perde nada.
        _count: {
          select: {
            payments: { where: { status: { in: ['APPROVED', 'REFUNDED'] } } },
            transactions: true,
          },
        },
      },
    });
    if (!b) return null;
    return {
      status: b.status,
      depositPaid: Number(b.deposit_paid),
      pagamentosLiquidados: b._count.payments,
      lancamentosNoCaixa: b._count.transactions,
    };
  }

  async deleteBooking(bookingId: string, tenantId: string): Promise<boolean> {
    // SEC: `deleteMany` e não `delete`. `delete` exige where único — aqui só o
    // id — e apagaria o agendamento de outra barbearia com o id certo.
    const { count } = await prisma.booking.deleteMany({
      where: { id: bookingId, tenant_id: tenantId },
    });
    return count > 0;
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
      select: {
        mp_access_token: true,
        mp_refresh_token: true,
        mp_token_expires_at: true,
      },
    });

    if (!tenant?.mp_access_token) return null;

    // SEC-6-1: cifrado em repouso. decrypt() devolve valores legados (plaintext,
    // gravados antes desta trilha) como estão — nenhum tenant conectado quebra.
    const accessToken = decrypt(tenant.mp_access_token);

    // O token do OAuth expira (~180 dias). Renovamos ANTES do vencimento, senão a
    // barbearia pararia de receber PIX do nada, meses depois da conexão.
    // Tokens antigos (colados na mão) não têm refresh nem expiração: seguem como estão.
    const expiresAt = tenant.mp_token_expires_at;
    const needsRefresh =
      !!tenant.mp_refresh_token &&
      !!expiresAt &&
      expiresAt.getTime() - Date.now() < MP_TOKEN_REFRESH_MARGIN_MS;

    if (!needsRefresh) return accessToken;

    try {
      const tokens = await mercadoPagoOAuthService.refreshAccessToken(
        decrypt(tenant.mp_refresh_token!),
      );
      await prisma.tenant.update({
        where: { id: tenantId },
        data: {
          mp_access_token: encrypt(tokens.accessToken),
          mp_refresh_token: encrypt(tokens.refreshToken),
          mp_token_expires_at: tokens.expiresAt,
        },
      });
      return tokens.accessToken;
    } catch {
      // Renovação falhou: devolve o token atual. Se ainda valer, o pagamento passa;
      // se já expirou, o MP recusa e o erro aparece no fluxo de pagamento — melhor
      // do que derrubar o agendamento inteiro aqui.
      return accessToken;
    }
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
