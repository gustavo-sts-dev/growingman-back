import { prisma } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';
import { parse, addMinutes, format } from 'date-fns';
import { z } from 'zod';
import { createBookingSchema } from '../schemas/booking.schema';
import { mercadoPagoService } from '../../payments/services/mercadopago.service';
import { blockedSlotRepository } from '../repositories/blocked-slot.repository';
import {
  getBrazilianDayStart,
  getBrazilianDayEnd,
  getBrazilianTimeParts,
  parseBrazilianDateTime,
} from '../../../shared/utils/timezone';
import type { BusinessHours } from '../utils/availability-grid';

// V1-S6 / LAN-B5: fonte ÚNICA da noção de "ocupado" na agenda de um barbeiro num dia.
// Um intervalo ocupado é expresso em MINUTOS DO DIA no fuso da barbearia
// (America/Sao_Paulo), o mesmo referencial usado pelos blocos (HH:mm) e pela grade
// de slots do availability. Assim `create` e `getAvailability` compartilham
// EXATAMENTE a mesma lógica e nunca divergem.
export interface BusyInterval {
  /** minuto do dia (0..1439) do início, no fuso BR */
  startMin: number;
  /** minuto do dia (0..1439) do fim, no fuso BR (exclusivo) */
  endMin: number;
  /** origem, para mensagens de erro contextualizadas */
  source: 'BOOKING' | 'BLOCK';
  /** nome do cliente (BOOKING) ou motivo do bloqueio (BLOCK), quando houver */
  label?: string | null;
}

// Sobreposição real de dois intervalos [aStart,aEnd) e [bStart,bEnd):
// aStart < bEnd AND aEnd > bStart. Fonte comum de create + availability.
export function intervalsOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): boolean {
  return aStart < bEnd && aEnd > bStart;
}

export class BookingService {
  async getAll(tenantId: string, filters: any = {}) {
    const where: any = { tenant_id: tenantId };

    if (filters.status) {
      where.status = filters.status === 'pending' ? 'PENDING_PAYMENT' : filters.status.toUpperCase();
    }

    if (filters.barberId) {
      where.items = {
        some: {
          barber_profile: {
            user_id: filters.barberId
          }
        }
      };
    }

    if (filters.date) {
      // Limites do dia no fuso da barbearia (America/Sao_Paulo), não em UTC:
      // um agendamento das 00:30 BR não deve cair no dia anterior.
      // parseBrazilianDate garante meia-noite BR; day start/end derivam do YMD BR.
      const startOfDay = getBrazilianDayStart(new Date(`${filters.date}T12:00:00.000-03:00`));
      const endOfDay = getBrazilianDayEnd(new Date(`${filters.date}T12:00:00.000-03:00`));
      where.start_time = {
        gte: startOfDay,
        lte: endOfDay
      };
    }

    // PERF-1-3: pagina de verdade. O schema de filtro (bookingFilterSchema) já
    // expõe page/limit (default 1/20) mas o service ignorava e sempre buscava
    // TODO o histórico do tenant — em barbearias antigas isso cresce sem limite
    // e degrada a rota mais usada do painel. Mantém o corpo da resposta como um
    // array puro (contrato já consumido pelo frontend); os metadados de
    // paginação vão em headers (X-Total-Count/X-Total-Pages/X-Page/X-Limit) para
    // não quebrar quem já espera `AgendaBooking[]`.
    const page = Number(filters.page) > 0 ? Number(filters.page) : 1;
    const limit = Number(filters.limit) > 0 ? Number(filters.limit) : 20;

    const [bookings, total] = await Promise.all([
      prisma.booking.findMany({
        where,
        include: {
          client: true,
          items: {
            include: {
              catalog_item: true,
              barber_profile: {
                include: { user: true }
              }
            }
          }
        },
        orderBy: { start_time: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.booking.count({ where }),
    ]);

    return {
      bookings,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(Math.ceil(total / limit), 1),
      },
    };
  }

  async getById(id: string, tenantId: string) {
    const booking = await prisma.booking.findFirst({
      where: { id, tenant_id: tenantId },
      include: {
        client: true,
        items: {
          include: {
            catalog_item: true,
            barber_profile: {
              include: { user: true }
            }
          }
        }
      }
    });

    if (!booking) throw new AppError('Booking not found', 404);
    return booking;
  }

  // LAN-B5: duração (minutos) de um serviço para dimensionar a janela [slot, slot+dur)
  // no availability. Se o serviço não existir (ex.: serviceId 'any' do painel), assume 30.
  // tenantId é opcional porque a rota /availability é pública e não o carrega; o id do
  // serviço é único, então a busca por id basta.
  async getServiceDuration(serviceId: string, tenantId?: string): Promise<number> {
    const service = await prisma.catalogItem.findFirst({
      where: {
        id: serviceId,
        type: 'SERVICE',
        ...(tenantId ? { tenant_id: tenantId } : {}),
      },
    });
    return service?.duration_minutes || 30;
  }

  // LAN-B5: resolve o barber_profile_id a partir do User id do barbeiro (o mesmo id que
  // o front envia em availability e no create). Mantém availability e create no MESMO
  // referencial de barbeiro — antes o availability comparava o User id contra
  // barber_profile_id e não casava nada. tenantId é opcional (rota pública); o User id
  // é único, então a busca por id basta.
  async getBarberProfileId(barberUserId: string, tenantId?: string): Promise<string | null> {
    const barber = await prisma.user.findFirst({
      where: {
        id: barberUserId,
        role: 'BARBER',
        ...(tenantId ? { tenant_id: tenantId } : {}),
      },
      include: { barber_profile: true },
    });
    return barber?.barber_profile?.id ?? null;
  }

  // Expediente do tenant DONO de um barbeiro (para a grade de availability).
  // A rota /availability é pública e não carrega tenantId; derivamos o tenant a
  // partir do próprio barbeiro (User.tenant_id → Tenant). Retorna null se o
  // barbeiro/tenant não existir (o chamador cai na grade vazia).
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

  // V1-S6 / LAN-B5: intervalos OCUPADOS (bookings + bloqueios) de um barbeiro num dia,
  // em minutos do dia no fuso da barbearia. Reutilizado por `create` (conflito) e por
  // `getAvailability` (grade de slots) para que as duas nunca divirjam.
  //
  // `dayAnchor` deve ser um instante DENTRO do dia desejado (ex.: meio-dia BR do dia).
  // `tx` permite executar dentro de uma transação (recheck de corrida no create).
  async getBusyIntervals(
    barberProfileId: string,
    dayAnchor: Date,
    tx: {
      bookingItem: { findMany: typeof prisma.bookingItem.findMany };
    } = prisma,
  ): Promise<BusyInterval[]> {
    const startOfDay = getBrazilianDayStart(dayAnchor);
    const endOfDay = getBrazilianDayEnd(dayAnchor);

    // 1) Bookings existentes do barbeiro no dia (exceto cancelados / no-show).
    const bookingItems = await tx.bookingItem.findMany({
      where: {
        barber_profile_id: barberProfileId,
        booking: {
          start_time: { gte: startOfDay, lte: endOfDay },
          status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        },
      },
      include: { booking: { include: { client: true } } },
    });

    const busy: BusyInterval[] = bookingItems.map((item) => {
      const start = getBrazilianTimeParts(new Date(item.booking.start_time));
      const end = getBrazilianTimeParts(new Date(item.booking.end_time));
      return {
        startMin: start.hours * 60 + start.minutes,
        endMin: end.hours * 60 + end.minutes,
        source: 'BOOKING' as const,
        label: (item.booking as any).client?.name ?? null,
      };
    });

    // 2) Bloqueios (pontuais + recorrentes) — janelas 'HH:mm' LOCAIS da barbearia.
    const blockedSlots = await blockedSlotRepository.findByBarberAndDate(
      barberProfileId,
      dayAnchor,
    );
    const toMinutes = (hhmm: string) => {
      const [h, m] = hhmm.split(':').map(Number);
      return h * 60 + m;
    };
    for (const slot of blockedSlots) {
      busy.push({
        startMin: toMinutes(slot.start_time),
        endMin: toMinutes(slot.end_time),
        source: 'BLOCK',
        label: slot.reason ?? null,
      });
    }

    return busy;
  }

  async create(tenantId: string, data: z.infer<typeof createBookingSchema>) {
    // PERF: as 3 buscas iniciais (service, barber, cliente existente) são leituras
    // independentes — dependem só de `data` + `tenantId`, não umas das outras.
    // Paraleliza com Promise.all para reduzir a latência do caminho comum de create.
    const [service, barber, existingCustomer] = await Promise.all([
      // 1. Service
      prisma.catalogItem.findFirst({
        where: { id: data.serviceId, tenant_id: tenantId, type: 'SERVICE' },
      }),
      // 2. Barber Profile
      prisma.user.findFirst({
        where: { id: data.barberId, tenant_id: tenantId, role: 'BARBER' },
        include: { barber_profile: true },
      }),
      // 3. Cliente existente (pode ser null → criado abaixo no primeiro acesso)
      prisma.user.findFirst({
        where: { phone: data.customerPhone, tenant_id: tenantId, role: 'CLIENT' },
      }),
    ]);

    if (!service) throw new AppError('Service not found', 404);
    if (!barber || !barber.barber_profile) throw new AppError('Barber not found', 404);

    // 3. Find or Create Customer
    let customer = existingCustomer;

    if (!customer) {
      customer = await prisma.user.create({
        data: {
          tenant_id: tenantId,
          role: 'CLIENT',
          name: data.customerName,
          phone: data.customerPhone,
          lgpd_consent_at: new Date(),
        }
      });
    }

    // 4. Calculate Times
    // Assumes data.date is YYYY-MM-DD and data.time is HH:mm
    // LAN-A3: data+hora são informadas no fuso da barbearia (America/Sao_Paulo,
    // UTC-03:00). Interpretar como UTC deslocava tudo em 3h (14:00 virava 11:00 local).
    // parseBrazilianDateTime monta o instante correto (`...-03:00`).
    // TODO: usar o fuso por-tenant quando existir (hoje fixo em America/Sao_Paulo).
    const startTime = parseBrazilianDateTime(data.date, data.time);
    const endTime = addMinutes(startTime, service.duration_minutes || 30);

    // SEC: impede agendamento no passado. `startTime` é o instante absoluto (com
    // offset BR); comparar com `Date.now()` é fuso-agnóstico. Tolerância de 1 min
    // absorve pequeno clock-skew para não recusar um slot que acabou de começar.
    const PAST_GRACE_MS = 60 * 1000;
    if (startTime.getTime() < Date.now() - PAST_GRACE_MS) {
      throw new AppError('Não é possível agendar em um horário no passado.', 400);
    }

    // Janela do novo agendamento em minutos do dia no fuso BR — o MESMO referencial
    // usado por getBusyIntervals (bookings + bloqueios) e pela grade do availability.
    const startParts = getBrazilianTimeParts(startTime);
    const endParts = getBrazilianTimeParts(endTime);
    const newStartMin = startParts.hours * 60 + startParts.minutes;
    const newEndMin = endParts.hours * 60 + endParts.minutes;

    const barberProfileId = barber.barber_profile.id;
    // Capturado fora da closure da transação: dentro do callback async o TS alarga
    // barber.barber_profile de volta para nullable.
    const commissionRate = Number(barber.barber_profile.default_commission_rate) || 0;

    // 4.5/4.6. Conflito = sobreposição real com QUALQUER intervalo ocupado (booking
    // existente OU bloqueio). Lógica única em getBusyIntervals + intervalsOverlap; não
    // há mais duas checagens paralelas que possam divergir.
    const assertFree = (busy: BusyInterval[]) => {
      const clash = busy.find((b) =>
        intervalsOverlap(newStartMin, newEndMin, b.startMin, b.endMin),
      );
      if (!clash) return;
      if (clash.source === 'BLOCK') {
        throw new AppError(
          `Este horário está bloqueado na agenda de ${barber.name}${
            clash.label ? ` (${clash.label})` : ''
          }. Escolha outro horário.`,
          409,
        );
      }
      throw new AppError(
        `Este horário já está ocupado. ${barber.name} já tem um agendamento às ${data.time} com ${
          clash.label || 'outro cliente'
        }.`,
        409,
      );
    };

    // Pré-checagem fora da transação (feedback rápido / caminho comum).
    assertFree(await this.getBusyIntervals(barberProfileId, startTime));

    // 5. Create Booking — LAN-C2: recheck de conflito + create dentro de uma
    // $transaction para reduzir a janela de corrida entre dois requests no mesmo slot.
    //
    // TODO (LAN-C2): READ COMMITTED + recheck NÃO garante 100% contra double-booking —
    // dois inserts concorrentes podem ambos passar no recheck antes de qualquer commit.
    // A garantia definitiva exige um lock consistente (ex.: SELECT pg_advisory_xact_lock
    // por (barber, dia) no início da transação) OU uma exclusion constraint no Postgres.
    // Não implementado aqui para não acoplar ao adapter atual; a transação apenas
    // encurta a janela. Ver getBusyIntervals como ponto único de recheck.
    const booking = await prisma.$transaction(async (tx) => {
      // Recheck imediatamente antes do insert, com o mesmo critério da pré-checagem.
      assertFree(await this.getBusyIntervals(barberProfileId, startTime, tx as any));

      return tx.booking.create({
        data: {
          tenant_id: tenantId,
          client_id: customer.id,
          start_time: startTime,
          end_time: endTime,
          status: 'PENDING_PAYMENT',
          total_amount: service.base_price,
          notes: data.notes || null,
          items: {
            create: {
              tenant_id: tenantId,
              catalog_item_id: service.id,
              barber_profile_id: barberProfileId,
              price_charged: service.base_price,
              commission_rate_applied: commissionRate
            }
          }
        },
        include: {
          client: true,
          items: {
            include: {
              catalog_item: true,
              barber_profile: { include: { user: true } }
            }
          }
        }
      });
    });

    let paymentData: { encodedImage: string; payload: string } | null = null;

    // ── Pagamento online do CLIENTE via MERCADO PAGO (LAN-A5) ──────────────
    // Decisão de produto: o Asaas fica reservado para a assinatura SaaS (barbearia
    // paga a plataforma). O pagamento do cliente pelo corte é via Mercado Pago,
    // usando as credenciais do DONO da barbearia (tenant.mp_access_token).
    //
    // Ativação: NÃO há mais flag hard-coded. O PIX é gerado quando:
    //   data.payNow === true  E  o tenant tem mp_access_token configurado.
    // Sem payNow → booking nasce em PENDING_PAYMENT e paga-se no local (a
    // confirmação presencial é feita via PATCH /:bookingId/status).
    if (data.payNow) {
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });

      if (!tenant?.mp_access_token) {
        throw new AppError('A barbearia ainda não configurou pagamentos online', 400);
      }

      // Zero-trust vem depois (webhook LAN-A6). Aqui só criamos a cobrança PIX
      // e persistimos um Payment PENDING ligado ao booking para conciliação.
      const pix = await mercadoPagoService.createPixPayment({
        accessToken: tenant.mp_access_token,
        value: Number(service.base_price),
        description: `Agendamento Icon: ${service.name}`,
        payerEmail: customer.email ?? undefined,
        externalReference: booking.id,
      });

      await prisma.payment.create({
        data: {
          tenant_id: tenantId,
          booking_id: booking.id,
          gateway_provider: 'MERCADO_PAGO',
          gateway_transaction_id: pix.transactionId,
          amount: service.base_price,
          payment_method: 'PIX',
          status: 'PENDING',
        },
      });

      // O front consome exatamente este formato (mesmo do Asaas): { encodedImage, payload }.
      paymentData = { encodedImage: pix.encodedImage, payload: pix.payload };
    }

    return { booking, payment: paymentData };
  }

  // MVP-S3-1: "Pagar no local". O agendamento nasce em PENDING_PAYMENT (não há
  // gateway do cliente ativo). A confirmação presencial é feita pela recepção/admin
  // via PATCH /:bookingId/status com status 'confirmed' (rota autenticada), que cai
  // aqui e leva o booking a CONFIRMED — habilitando-o para o checkout/finalização.
  // Não há trava de fluxo: qualquer transição para um status válido é permitida.
  //
  // LAN-C5: ao CANCELAR, aplica a política de antecedência do tenant
  // (cancellation_policy_hours) e, ao marcar NO_SHOW, contabiliza o no-show do
  // cliente. O retorno passa a ser um objeto { booking, withinPolicy, depositForfeited }
  // para que o chamador saiba se o cancelamento caiu dentro da política e se o
  // sinal (deposit_paid) foi retido — sem NUNCA bloquear a transição.
  //   - withinPolicy:      true  → cancelamento no prazo (não-CANCELLED usa null)
  //   - depositForfeited:  true  → sinal retido (cancelamento tardio com depósito > 0)
  async updateStatus(id: string, tenantId: string, status: string) {
    const validStatuses = ['PENDING_PAYMENT', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'];
    const newStatus = status.toUpperCase().replace('-', '_');

    if (!validStatuses.includes(newStatus)) {
      throw new AppError('Invalid status', 400);
    }

    const booking = await prisma.booking.findFirst({
      where: { id, tenant_id: tenantId }
    });

    if (!booking) throw new AppError('Booking not found', 404);

    // ── NO_SHOW (LAN-C5) ────────────────────────────────────────────────
    // Marca o booking como NO_SHOW e, atomicamente, incrementa o no_show_count
    // do cliente. O incremento e a mudança de status compartilham a MESMA
    // transação para não deixar o contador dessincronizado do status. Só há o
    // que incrementar quando o booking tem um client_id (agendamentos sem
    // cliente cadastrado — ex.: encaixe anônimo — não contam no-show de ninguém).
    if (newStatus === 'NO_SHOW') {
      const updatedBooking = await prisma.$transaction(async (tx) => {
        const updated = await tx.booking.update({
          where: { id },
          data: { status: newStatus as any },
        });

        if (booking.client_id) {
          await tx.user.update({
            where: { id: booking.client_id },
            data: { no_show_count: { increment: 1 } },
          });
        }

        return updated;
      });

      return { booking: updatedBooking, withinPolicy: null, depositForfeited: false };
    }

    // ── CANCELLED (LAN-C5) ──────────────────────────────────────────────
    // Aplica a política de antecedência do tenant. start_time é um instante
    // ABSOLUTO (Timestamptz), então comparar com "agora" (new Date()) já rende
    // as horas restantes corretamente, independentemente de fuso.
    if (newStatus === 'CANCELLED') {
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
      // Fallback ao default do schema (2h) caso o tenant não seja resolvido.
      const policyHours = tenant?.cancellation_policy_hours ?? 2;

      const MS_PER_HOUR = 1000 * 60 * 60;
      const hoursUntilStart =
        (new Date(booking.start_time).getTime() - Date.now()) / MS_PER_HOUR;

      // "No prazo" = falta pelo menos a janela mínima da política. Se falta MENOS
      // (ou o horário já passou), é um cancelamento tardio, fora da política.
      const withinPolicy = hoursUntilStart >= policyHours;

      const depositPaid = Number(booking.deposit_paid);
      // Regra de negócio: cancelamento tardio COM sinal → o sinal é retido (não
      // devolvido). Cancelamento no prazo, ou sem sinal, não retém nada.
      const depositForfeited = !withinPolicy && depositPaid > 0;

      // O cancelamento NUNCA é bloqueado — a política só define a penalidade.
      const updatedBooking = await prisma.booking.update({
        where: { id },
        data: { status: newStatus as any },
      });

      // TODO (estorno real): quando o cancelamento é no prazo (withinPolicy) e há
      // deposit_paid > 0, o sinal deve ser DEVOLVIDO ao cliente. O estorno de fato
      // acontece no gateway de pagamento (Mercado Pago) de forma ASSÍNCRONA e está
      // fora do escopo desta task. O ponto de entrada será o webhook de pagamento
      // ao receber o evento REFUNDED (ver payments/*): lá o Payment vira REFUNDED e
      // o valor retorna ao cliente. Aqui apenas sinalizamos depositForfeited para o
      // chamador/registro; NÃO disparamos estorno.
      return { booking: updatedBooking, withinPolicy, depositForfeited };
    }

    // ── Demais transições ───────────────────────────────────────────────
    // Comportamento inalterado: apenas atualiza o status. withinPolicy/
    // depositForfeited não se aplicam a estas transições.
    const updatedBooking = await prisma.booking.update({
      where: { id },
      data: { status: newStatus as any }
    });

    return { booking: updatedBooking, withinPolicy: null, depositForfeited: false };
  }
}

export const bookingService = new BookingService();
