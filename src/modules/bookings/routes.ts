import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import { Role } from '@prisma/client';
import { bookingController } from './controllers/booking.controller';
import {
  createBookingSchema,
  updateBookingStatusSchema,
  bookingFilterSchema,
  bookingIdParamSchema,
  availabilityQuerySchema,
  clientLookupQuerySchema,
  checkoutBodySchema,
  createPaymentRequestSchema,
  dayGridQuerySchema,
} from './schemas/booking.schema';
import {
  createBlockedSlotSchema,
  blockedSlotFilterSchema,
  blockedSlotIdParamSchema,
} from './schemas/blocked-slot.schema';
import z from 'zod';
import { blockedSlotController } from './controllers/blocked-slot.controller';

// Papéis de gestão da agenda: admin, recepção e o próprio barbeiro.
// CLIENT não pode gerir/visualizar a agenda administrativa.
const MANAGEMENT_ROLES: Role[] = ['TENANT_ADMIN', 'RECEPTIONIST', 'BARBER'];
const BLOCKED_SLOT_ROLES: Role[] = ['TENANT_ADMIN', 'BARBER'];

export async function bookingRoutes(app: FastifyInstance) {
  // Public Routes (Booking Page)
  app.post('/', {
    config: {
      rateLimit: {
        max: 15,
        timeWindow: '1 hour'
      }
    },
    schema: {
      tags: ['Bookings'],
      summary: 'Create a new booking',
      body: createBookingSchema,
    }
  }, bookingController.create as any);

  // Pré-preenche o nome no fluxo público: o telefone é a identidade do cliente.
  //
  // SEC: a rota é pública e devolve o NOME de quem tem aquele telefone — ou
  // seja, quem souber o tenantId pode varrer faixas de número e colher pares
  // nome↔telefone. O frontend faz UMA consulta por telefone válido (com
  // debounce), então 10/min cobre de sobra alguém corrigindo o próprio número e
  // derruba a varredura em massa de 43 mil/dia por IP para ~14 mil.
  app.get('/client-lookup', {
    config: {
      rateLimit: { max: 10, timeWindow: '1 minute' },
    },
    schema: {
      tags: ['Bookings'],
      summary: 'Find an existing client name by phone (public booking flow)',
      querystring: clientLookupQuerySchema,
    },
  }, bookingController.lookupClient as any);

  app.get('/availability', {
    schema: {
      tags: ['Bookings'],
      summary: 'Get available times for a barber on a specific date',
      querystring: availabilityQuerySchema,
    }
  }, bookingController.getAvailability as any);

  // Authenticated Routes (Admin/Barber Panel)
  app.get('/', {
    onRequest: [app.authenticate, app.authorize(MANAGEMENT_ROLES)],
    schema: {
      tags: ['Bookings'],
      summary: 'List bookings',
      querystring: bookingFilterSchema,
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.list as any);

  app.get('/:bookingId', {
    onRequest: [app.authenticate, app.authorize(MANAGEMENT_ROLES)],
    schema: {
      tags: ['Bookings'],
      summary: 'Get booking by ID',
      params: bookingIdParamSchema,
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.getById as any);

  app.patch('/:bookingId/status', {
    onRequest: [app.authenticate, app.authorize(MANAGEMENT_ROLES)],
    schema: {
      tags: ['Bookings'],
      summary: 'Update booking status',
      params: bookingIdParamSchema,
      body: updateBookingStatusSchema,
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.updateStatus as any);

  // Excluir de vez um agendamento CANCELADO — a regra de quando isso é
  // permitido vive no serviço.
  //
  // BARBER fica de fora, ao contrário do PATCH de status logo acima: cancelar é
  // operação do dia a dia e reversível, apagar é definitivo e mexe no histórico
  // da barbearia inteira.
  app.delete('/:bookingId', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'RECEPTIONIST'])],
    config: {
      rateLimit: { max: 30, timeWindow: '1 minute' },
    },
    schema: {
      tags: ['Bookings'],
      summary: 'Delete a cancelled booking',
      params: bookingIdParamSchema,
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.remove as any);

  // MVP-S3-2: Checkout / finalização (registra comissão + fidelidade)
  app.post('/:bookingId/checkout', {
    onRequest: [app.authenticate, app.authorize(MANAGEMENT_ROLES)],
    schema: {
      tags: ['Bookings'],
      summary: 'Finalize (checkout) a confirmed booking',
      params: bookingIdParamSchema,
      body: checkoutBodySchema,
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.checkout as any);

  app.post('/:bookingId/payment-request', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'BARBER'])],
    schema: {
      tags: ['Bookings', 'Payments'],
      summary: 'Create PIX QR code or credit-card payment link at checkout',
      params: bookingIdParamSchema,
      body: createPaymentRequestSchema,
      security: [{ bearerAuth: [] }],
    },
  }, bookingController.createPaymentRequest as any);

  // Blocked Slots Routes
  app.post('/blocked-slots', {
    onRequest: [app.authenticate, app.authorize(BLOCKED_SLOT_ROLES)],
    schema: {
      tags: ['Bookings', 'Blocked Slots'],
      summary: 'Create blocked slot',
      body: createBlockedSlotSchema,
      security: [{ bearerAuth: [] }]
    }
  }, blockedSlotController.create as any);

  /*
    Área do cliente. `authorize(['CLIENT'])` limita quem entra, mas quem é o dono
    dos dados sai do token dentro do controller — papel diz o que a pessoa pode
    fazer, não de quem são os agendamentos.
  */
  app.get('/my', {
    onRequest: [app.authenticate, app.authorize(['CLIENT'])],
    schema: {
      tags: ['Bookings', 'Customer'],
      summary: "List the authenticated client's own bookings",
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.getMyBookings as any);

  app.post('/my/:bookingId/cancel', {
    onRequest: [app.authenticate, app.authorize(['CLIENT'])],
    config: {
      // Cancelar é raro e destrutivo; um laço aqui limparia uma agenda inteira.
      rateLimit: { max: 10, timeWindow: '5 minutes' },
    },
    schema: {
      tags: ['Bookings', 'Customer'],
      summary: 'Cancel own booking',
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.cancelMyBooking as any);

  // Grade de horários do dia (linhas da agenda), derivada do expediente do tenant.
  app.get('/day-grid', {
    onRequest: [app.authenticate, app.authorize(BLOCKED_SLOT_ROLES)],
    schema: {
      tags: ['Bookings'],
      summary: 'Time grid for a given day, from the tenant schedule',
      querystring: dayGridQuerySchema,
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.getDayGrid as any);

  app.get('/blocked-slots', {
    onRequest: [app.authenticate, app.authorize(BLOCKED_SLOT_ROLES)],
    schema: {
      tags: ['Bookings', 'Blocked Slots'],
      summary: 'List blocked slots',
      querystring: blockedSlotFilterSchema,
      security: [{ bearerAuth: [] }]
    }
  }, blockedSlotController.list as any);

  app.delete('/blocked-slots/:id', {
    onRequest: [app.authenticate, app.authorize(BLOCKED_SLOT_ROLES)],
    schema: {
      tags: ['Bookings', 'Blocked Slots'],
      summary: 'Delete blocked slot',
      params: blockedSlotIdParamSchema,
      security: [{ bearerAuth: [] }]
    }
  }, blockedSlotController.delete as any);
}
