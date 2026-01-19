import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import { bookingController } from './controllers/booking.controller';
import { createBookingSchema, updateBookingStatusSchema, bookingFilterSchema, bookingIdParamSchema } from './schemas/booking.schema';
import z from 'zod';

export async function bookingRoutes(app: FastifyInstance) {
  // Public Routes (Booking Page)
  app.withTypeProvider<ZodTypeProvider>().post('/', {
    config: {
      rateLimit: {
        max: 10,
        timeWindow: '1 hour'
      }
    },
    schema: {
      tags: ['Bookings'],
      summary: 'Create a new booking',
      body: createBookingSchema
    }
  }, bookingController.create);

  app.withTypeProvider<ZodTypeProvider>().get('/availability', {
    schema: {
      tags: ['Bookings'],
      summary: 'Check availability for a barber on a date',
      querystring: z.object({
        barberId: z.string(),
        date: z.string()
      })
    }
  }, bookingController.checkAvailability);

  // Authenticated Routes (Admin/Barber Panel)
  app.withTypeProvider<ZodTypeProvider>().get('/', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Bookings'],
      summary: 'List bookings',
      querystring: bookingFilterSchema,
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.list);

  app.withTypeProvider<ZodTypeProvider>().get('/customers', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Bookings', 'Customers'],
      summary: 'List customers',
      querystring: z.object({
        page: z.coerce.number().optional().default(1),
        limit: z.coerce.number().optional().default(20),
        search: z.string().optional()
      }),
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.getCustomers);

  app.withTypeProvider<ZodTypeProvider>().get('/:bookingId', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Bookings'],
      summary: 'Get booking by ID',
      params: bookingIdParamSchema,
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.getById);

  app.withTypeProvider<ZodTypeProvider>().patch('/:bookingId/status', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Bookings'],
      summary: 'Update booking status',
      params: bookingIdParamSchema,
      body: updateBookingStatusSchema,
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.updateStatus);

  app.withTypeProvider<ZodTypeProvider>().patch('/:bookingId/cancel', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Bookings'],
      summary: 'Cancel booking',
      params: bookingIdParamSchema,
      body: {
        type: 'object',
        properties: {
          cancellationReason: { type: 'string' }
        }
      },
      security: [{ bearerAuth: [] }]
    }
  }, bookingController.cancel);

  // Blocked Slots Routes
  app.withTypeProvider<ZodTypeProvider>().post('/blocked-slots', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Bookings'],
      summary: 'Block a time slot',
      security: [{ bearerAuth: [] }]
    }
  }, async (req: FastifyRequest, reply: FastifyReply) => {
    const { blockedSlotController } = await import('./controllers/blocked-slot.controller');
    return blockedSlotController.create(req, reply);
  });

  app.withTypeProvider<ZodTypeProvider>().get('/blocked-slots', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Bookings'],
      summary: 'List blocked slots',
      security: [{ bearerAuth: [] }]
    }
  }, async (req: FastifyRequest, reply: FastifyReply) => {
    const { blockedSlotController } = await import('./controllers/blocked-slot.controller');
    return blockedSlotController.list(req, reply);
  });

  app.withTypeProvider<ZodTypeProvider>().delete('/blocked-slots/:id', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Bookings'],
      summary: 'Delete a blocked slot',
      security: [{ bearerAuth: [] }]
    }
  }, async (req: FastifyRequest, reply: FastifyReply) => {
    const { blockedSlotController } = await import('./controllers/blocked-slot.controller');
    return blockedSlotController.delete(req, reply);
  });
}
