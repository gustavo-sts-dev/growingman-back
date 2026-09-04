import { FastifyReply, FastifyRequest } from "fastify";
import { bookingService } from "../services/booking.service";
import { checkoutService } from "../services/checkout.service";
import {
  createBookingSchema,
  updateBookingStatusSchema,
  bookingFilterSchema,
  clientLookupQuerySchema,
  checkoutBodySchema,
  createPaymentRequestSchema,
  dayGridQuerySchema,
} from "../schemas/booking.schema";
import { z } from "zod";
import { paymentRequestService } from '../services/payment-request.service';
import { requireUserId } from '../../../shared/utils/require-tenant';
import { AppError } from "../../../shared/errors/AppError";
import { tenantStorage } from "../../../shared/plugins/prisma";
import { requireTenantId } from "../../../shared/utils/require-tenant";
import {
  resolveOptionalTenantId,
  verifiedSessionPayload,
} from "../../../shared/utils/resolve-tenant";
import { availabilityService } from "../services/availability.service";

export class BookingController {
  create = async (req: FastifyRequest<{ Body: z.infer<typeof createBookingSchema> & { tenantId?: string } }>, reply: FastifyReply) => {
    // Esta rota é PÚBLICA (sem app.authenticate), então `req.user` nunca é populado
    // — nem para quem está logado no dashboard. A página pública manda o tenantId no
    // body; o painel não manda nada e dependia de um req.user que não existe, caindo
    // em "Tenant ID é obrigatório". resolveOptionalTenantId cobre os dois: body e,
    // no painel, o cookie accessToken (com verificação de assinatura).
    const tenantId = resolveOptionalTenantId(req, req.body.tenantId);

    if (!tenantId) {
      throw new AppError('Tenant ID é obrigatório', 400);
    }

    // A janela de MAX_ADVANCE_DAYS vale para quem agenda pela página pública.
    // O painel é dispensado: lá a data do agendamento é a data que a recepção
    // está navegando na agenda, e limitar isso quebraria o uso normal do dono.
    // Sem sessão válida = página pública, então a regra vale (fail-closed).
    const doPainel = verifiedSessionPayload(req) !== null;

    const booking = await bookingService.create(tenantId, req.body, {
      enforceAdvanceLimit: !doPainel,
      // Encaixe é decisão de quem está no balcão, não de quem agenda pelo link:
      // exigir a sessão do painel impede que um POST direto na rota pública
      // marque em cima de um horário já ocupado só mandando `encaixe: true`.
      allowOverlap: doPainel && req.body.encaixe === true,
      // Mesma porta, mesma chave: o encaixe também dispensa a recusa de horário
      // passado, porque quem chega sem hora marcada é registrado depois de ser
      // atendido. Na página pública isso continua barrado — lá "no passado" é
      // erro de digitação ou tentativa de sujar a agenda, nunca um encaixe.
      allowPast: doPainel && req.body.encaixe === true,
      // Mesmo raciocínio: sem telefone só no balcão. Na página pública ele é a
      // identidade do cliente, e um agendamento sem contato ali é um cliente
      // que ninguém consegue lembrar, confirmar nem reconhecer na volta.
      requirePhone: !doPainel,
    });
    return reply.code(201).send(booking);
  };

  /**
   * Rota pública: PRIMEIRO nome do cliente já cadastrado com este telefone.
   *
   * O campo se chama `firstName` de propósito — deixa explícito para quem
   * consumir que isto não é o nome completo e não serve para preencher o
   * formulário (ver findClientFirstNameByPhone).
   */
  lookupClient = async (
    req: FastifyRequest<{ Querystring: z.infer<typeof clientLookupQuerySchema> }>,
    reply: FastifyReply,
  ) => {
    const { tenantId, phone } = req.query;
    const firstName = await bookingService.findClientFirstNameByPhone(tenantId, phone);
    return reply.send({ firstName });
  };

  getById = async (req: FastifyRequest<{ Params: { bookingId: string } }>, reply: FastifyReply) => {
    const { bookingId } = req.params;

    // SEC: rota autenticada — o tenant vem SEMPRE do token, nunca da query.
    // Havia aqui um fallback `|| req.query.tenantId`. Hoje ele era inalcançável
    // (o guard garante req.user), mas é o tipo de código que vira vazamento
    // entre barbearias no dia em que alguém tornar a rota pública.
    const tenantId = req.user?.tenantId;
    if (!tenantId) throw new AppError('Tenant ID é obrigatório', 400);

    const booking = await bookingService.getById(bookingId, tenantId);
    return reply.send(booking);
  };

  remove = async (
    req: FastifyRequest<{ Params: { bookingId: string } }>,
    reply: FastifyReply,
  ) => {
    // SEC: rota autenticada — o tenant vem SEMPRE do token, como no getById.
    const tenantId = req.user?.tenantId;
    if (!tenantId) throw new AppError('Tenant ID é obrigatório', 400);

    await bookingService.deleteCancelled(req.params.bookingId, tenantId);
    return reply.code(204).send();
  };

  list = async (req: FastifyRequest<{ Querystring: z.infer<typeof bookingFilterSchema> }>, reply: FastifyReply) => {
    const filters = req.query as z.infer<typeof bookingFilterSchema> & {
      barberId?: string;
    };

    // SEC: mesmo motivo do getById — rota autenticada, tenant sempre do token.
    const tenantId = req.user?.tenantId;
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
  // `paymentMethod` (body) lança a receita no caixa; corte já pago online dispensa.
  checkout = async (
    req: FastifyRequest<{ Params: { bookingId: string }; Body: z.infer<typeof checkoutBodySchema> }>,
    reply: FastifyReply,
  ) => {
    const { bookingId } = req.params;
    // Rota autenticada: valida o tenantId (o tenantStorage do preHandler resolve o
    // isolamento dentro do service; aqui garantimos a invariante de sessão).
    requireTenantId(req);

    const result = await checkoutService.finalizeBooking(bookingId, req.body?.paymentMethod, req.body?.amount);
    return reply.send(result);
  };

  createPaymentRequest = async (
    req: FastifyRequest<{ Params: { bookingId: string }; Body: z.infer<typeof createPaymentRequestSchema> }>,
    reply: FastifyReply,
  ) => {
    const result = await paymentRequestService.create(bookingIdFrom(req), req.body, {
      userId: requireUserId(req),
      tenantId: requireTenantId(req),
      role: req.user.role,
    });
    return reply.code(201).send(result);
  };

  /**
   * Grade do dia para a agenda do painel.
   *
   * Diferente de `getAvailability`: aqui não entra barbeiro nem ocupação — são as
   * LINHAS da tabela, o expediente da barbearia naquele dia. Quem está ocupado
   * é resolvido pela própria tela, que já tem os agendamentos.
   */
  /** Agendamentos do próprio cliente autenticado. */
  getMyBookings = async (req: FastifyRequest, reply: FastifyReply) => {
    const tenantId = requireTenantId(req);
    // O dono vem do TOKEN, nunca da query: é o único jeito de a rota não virar
    // um leitor de agenda alheia com um id chutado.
    const clientId = requireUserId(req);

    return reply.send(await bookingService.listForClient(clientId, tenantId));
  };

  /** Cancelamento feito pelo próprio cliente. */
  cancelMyBooking = async (
    req: FastifyRequest<{ Params: { bookingId: string } }>,
    reply: FastifyReply,
  ) => {
    const tenantId = requireTenantId(req);
    const clientId = requireUserId(req);

    const result = await bookingService.cancelAsClient(
      req.params.bookingId,
      clientId,
      tenantId,
    );

    return reply.send({
      booking: result.booking,
      // A tela precisa saber se foi fora do prazo para explicar o sinal retido.
      withinPolicy: result.withinPolicy,
      depositForfeited: result.depositForfeited,
    });
  };

  getDayGrid = async (
    req: FastifyRequest<{ Querystring: { date: string } }>,
    reply: FastifyReply,
  ) => {
    const tenantId = requireTenantId(req);
    const { date } = dayGridQuerySchema.parse(req.query);

    return reply.send(await bookingService.getDayGrid(tenantId, date));
  };

  getAvailability = async (
    req: FastifyRequest<{
      Querystring: { barberId: string; date: string; serviceId?: string; serviceIds?: string[] };
    }>,
    reply: FastifyReply,
  ) => {
    const { barberId } = req.query;

    // Rota PÚBLICA: normalmente não há sessão. Antes, a consulta inteira abaixo
    // rodava SEM tenant nenhum — cada query cruzava todas as barbearias e só
    // não vazava porque os ids são uuid. O tenant sai do PRÓPRIO barbeiro (o
    // único lookup que precisa ser global aqui) e daqui pra frente tudo roda
    // escopado pelo contexto.
    const tenantId =
      req.user?.tenantId ?? (await bookingService.getTenantIdByBarber(barberId)) ?? undefined;

    // Barbeiro inexistente: nada a oferecer — e nada a vazar.
    if (!tenantId) {
      return reply.send({ availableSlots: [] });
    }

    return tenantStorage.run({ tenantId }, () =>
      this.calcularDisponibilidade(req, reply, tenantId),
    );
  };

  /**
   * Grade de horários. Só é chamada DENTRO do contexto de tenant.
   *
   * A regra vive em `AvailabilityService`: o agente de IA precisa da MESMA
   * resposta, e uma segunda implementação divergiria no primeiro ajuste — o
   * agente ofereceria horário que a criação recusa, depois de já ter dito
   * "confirmado" para o cliente.
   */
  private calcularDisponibilidade = async (
    req: FastifyRequest<{
      Querystring: { barberId: string; date: string; serviceId?: string; serviceIds?: string[] };
    }>,
    reply: FastifyReply,
    tenantId: string,
  ) => {
    const { barberId, date, serviceId, serviceIds } = req.query;
    // O schema já transformou `serviceIds` de "a,b,c" em array. `serviceId`
    // segue aceito para o painel (sentinela 'any') e para bundle antigo.
    const servicosDaConsulta = serviceIds?.length ? serviceIds : serviceId ? [serviceId] : [];

    const availableSlots = await availabilityService.slotsLivres({
      tenantId,
      barberId,
      date,
      serviceIds: servicosDaConsulta,
    });

    return reply.send({ availableSlots });
  };
}

function bookingIdFrom(req: FastifyRequest<{ Params: { bookingId: string } }>) {
  return req.params.bookingId;
}

export const bookingController = new BookingController();
