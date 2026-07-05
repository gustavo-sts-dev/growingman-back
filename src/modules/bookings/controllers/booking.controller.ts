import { FastifyReply, FastifyRequest } from "fastify";
import { bookingService, intervalsOverlap } from "../services/booking.service";
import { checkoutService } from "../services/checkout.service";
import {
  createBookingSchema,
  updateBookingStatusSchema,
  bookingFilterSchema,
} from "../schemas/booking.schema";
import { z } from "zod";
import { AppError } from "../../../shared/errors/AppError";
import { requireTenantId } from "../../../shared/utils/require-tenant";
import {
  getBrazilianTimeParts,
  getBrazilianYMD,
} from "../../../shared/utils/timezone";

// LAN-B5: grade fixa de slots de 30min, 08:00–17:30 (pausa de almoço 12:00–13:00).
// Fonte única do availability. TODO(expediente-por-tenant): derivar do tenant
// (horário de abertura/fechamento + intervalos) quando o schema suportar; hoje
// fixo. A filtragem de disponibilidade NÃO é hardcoded — usa getBusyIntervals.
const DEFAULT_AVAILABILITY_SLOTS = [
  '08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30',
  '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30',
  '17:00', '17:30',
] as const;

export class BookingController {
  create = async (req: FastifyRequest<{ Body: z.infer<typeof createBookingSchema> & { tenantId?: string } }>, reply: FastifyReply) => {
    // Para agendamentos públicos, o tenantId vem no body. Para logado, vem do req.user
    // (undefined em rota pública — daí o optional chaining, não `as any`).
    const tenantId = req.user?.tenantId || req.body.tenantId;

    if (!tenantId) {
      throw new AppError('Tenant ID é obrigatório', 400);
    }

    const booking = await bookingService.create(tenantId, req.body);
    return reply.code(201).send(booking);
  };

  getById = async (req: FastifyRequest<{ Params: { bookingId: string }; Querystring: { tenantId?: string } }>, reply: FastifyReply) => {
    const { bookingId } = req.params;
    const tenantId = req.user?.tenantId || req.query.tenantId;

    if (!tenantId) throw new AppError('Tenant ID é obrigatório', 400);

    const booking = await bookingService.getById(bookingId, tenantId);
    return reply.send(booking);
  };

  list = async (req: FastifyRequest<{ Querystring: z.infer<typeof bookingFilterSchema> & { tenantId?: string } }>, reply: FastifyReply) => {
    const filters = req.query as z.infer<typeof bookingFilterSchema> & {
      tenantId?: string;
      barberId?: string;
    };
    const tenantId = req.user?.tenantId || filters.tenantId;

    if (!tenantId) throw new AppError('Tenant ID é obrigatório', 400);

    // Se quem está logado for um barbeiro, força o filtro para mostrar só os agendamentos dele.
    // req.user.sub === user.id (ambos assinados como user.id no generateTokenPair).
    if (req.user?.role === 'BARBER') {
      filters.barberId = req.user.sub;
    }

    const { bookings, pagination } = await bookingService.getAll(tenantId, filters);

    // PERF-1-3: corpo continua um array puro (contrato já consumido pelo
    // frontend); metadados de paginação vão em headers para não quebrar quem
    // já espera `AgendaBooking[]` no body.
    reply.header('X-Total-Count', String(pagination.total));
    reply.header('X-Total-Pages', String(pagination.totalPages));
    reply.header('X-Page', String(pagination.page));
    reply.header('X-Limit', String(pagination.limit));

    return reply.send(bookings);
  };

  updateStatus = async (req: FastifyRequest<{ Params: { bookingId: string }; Body: z.infer<typeof updateBookingStatusSchema> }>, reply: FastifyReply) => {
    const { bookingId } = req.params;
    const tenantId = requireTenantId(req); // rota autenticada: tenantId sempre presente

    const result = await bookingService.updateStatus(
      bookingId,
      tenantId,
      req.body.status,
    );
    return reply.send(result);
  };

  // MVP-S3-2: Finaliza (checkout) um agendamento CONFIRMED — transiciona para
  // COMPLETED, registra a comissão no ledger e credita fidelidade. O tenantId é
  // resolvido pelo tenantStorage (preHandler do authPlugin) dentro do service.
  checkout = async (req: FastifyRequest<{ Params: { bookingId: string } }>, reply: FastifyReply) => {
    const { bookingId } = req.params;
    // Rota autenticada: valida o tenantId (o tenantStorage do preHandler resolve o
    // isolamento dentro do service; aqui garantimos a invariante de sessão).
    requireTenantId(req);

    const result = await checkoutService.finalizeBooking(bookingId);
    return reply.send(result);
  };

  getAvailability = async (req: FastifyRequest<{ Querystring: { barberId: string; date: string; serviceId: string } }>, reply: FastifyReply) => {
    const { barberId, date, serviceId } = req.query;
    const tenantId = req.user?.tenantId; // rota pública: normalmente undefined.

    // LAN-B5: grade fixa de slots (ver DEFAULT_AVAILABILITY_SLOTS no topo do arquivo).
    const allSlots = DEFAULT_AVAILABILITY_SLOTS;

    // LAN-A3: âncora ao meio-dia BR do dia pedido (evita virada de data em UTC).
    const dayAnchor = new Date(`${date}T12:00:00.000-03:00`);

    // LAN-B5: availability e create precisam falar do MESMO barbeiro. O front envia o
    // User id do barbeiro; getBusyIntervals precisa do barber_profile_id. Se não
    // resolver, não há barbeiro válido → sem horários.
    const barberProfileId = await bookingService.getBarberProfileId(barberId, tenantId);
    if (!barberProfileId) {
      return reply.send({ availableSlots: [] });
    }

    // LAN-B5 (bug corrigido): a DURAÇÃO do serviço importa. Um slot só está disponível
    // se [slot, slot+duração) não sobrepõe NENHUM booking/bloqueio — antes comparava só
    // o início do slot. serviceId pode ser 'any' (painel) → duração padrão 30min.
    const durationMin = await bookingService.getServiceDuration(serviceId, tenantId);

    // Fonte ÚNICA de "ocupado" (bookings + bloqueios), a mesma usada no create.
    const busy = await bookingService.getBusyIntervals(barberProfileId, dayAnchor);

    // LAN-A3: "hoje" e "hora atual" no fuso da barbearia (Intl, não fuso do servidor).
    const now = new Date();
    const isToday = date === getBrazilianYMD(now);
    const { hours: currentHour, minutes: currentMinute } = getBrazilianTimeParts(now);
    const nowMin = currentHour * 60 + currentMinute;

    const availableSlots = allSlots.filter(slot => {
      const [h, m] = slot.split(':').map(Number);
      const slotStart = h * 60 + m;
      const slotEnd = slotStart + durationMin;

      // Passado (só hoje): o slot precisa começar depois do horário atual.
      if (isToday && slotStart <= nowMin) return false;

      // Livre = a janela [slotStart, slotEnd) não sobrepõe nenhum intervalo ocupado
      // (mesma sobreposição real do create: aStart < bEnd && aEnd > bStart).
      return !busy.some(b => intervalsOverlap(slotStart, slotEnd, b.startMin, b.endMin));
    });

    return reply.send({ availableSlots });
  };
}

export const bookingController = new BookingController();
