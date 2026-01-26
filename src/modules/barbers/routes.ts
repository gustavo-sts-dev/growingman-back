import { FastifyInstance } from 'fastify';
import { barberController } from './controllers/barber.controller';
import { googleCalendarController } from './controllers/google-calendar.controller';
import { createBarberSchema, updateBarberSchema, barberFilterSchema, barberIdParamSchema } from './schemas/barber.schema';

export async function barberRoutes(app: FastifyInstance) {


  app.get('/', {
    schema: {
      tags: ['Barbers'],
      summary: 'List all barbers',
      querystring: barberFilterSchema,
    },
  }, barberController.list);

  app.get('/:barberId', {
    schema: {
      tags: ['Barbers'],
      summary: 'Get barber by ID',
      params: barberIdParamSchema,
    },
  }, barberController.getById);

  app.get('/:barberId/stats', {
    schema: {
      tags: ['Barbers'],
      summary: 'Get barber statistics',
      params: barberIdParamSchema,
    },
  }, barberController.getStats);

  // Rota pública para callback do Google (autenticação via state param)
  app.get('/google-calendar/callback', {
    schema: {
      tags: ['Google Calendar'],
      summary: 'Google Calendar OAuth callback',
    },
  }, googleCalendarController.handleCallback);


  app.register(async (protectedRoutes) => {
    protectedRoutes.addHook('onRequest', app.authenticate);

    protectedRoutes.post('/', {
      schema: {
        tags: ['Barbers'],
        summary: 'Create a new barber',
        body: createBarberSchema,
        security: [{ bearerAuth: [] }]
      },
    }, barberController.create);

    protectedRoutes.put('/:barberId', {
      schema: {
        tags: ['Barbers'],
        summary: 'Update a barber',
        params: barberIdParamSchema,
        body: updateBarberSchema,
        security: [{ bearerAuth: [] }]
      },
    }, barberController.update);

    protectedRoutes.delete('/:barberId', {
      schema: {
        tags: ['Barbers'],
        summary: 'Delete a barber',
        params: barberIdParamSchema,
        security: [{ bearerAuth: [] }]
      },
    }, barberController.delete);

    // Google Calendar routes
    protectedRoutes.get('/google-calendar/auth-url', {
      schema: {
        tags: ['Google Calendar'],
        summary: 'Get Google Calendar OAuth URL',
        security: [{ bearerAuth: [] }]
      },
    }, googleCalendarController.getAuthUrl);

    protectedRoutes.get('/google-calendar/status', {
      schema: {
        tags: ['Google Calendar'],
        summary: 'Get Google Calendar connection status',
        security: [{ bearerAuth: [] }]
      },
    }, googleCalendarController.getStatus);

    protectedRoutes.delete('/google-calendar/disconnect', {
      schema: {
        tags: ['Google Calendar'],
        summary: 'Disconnect Google Calendar',
        security: [{ bearerAuth: [] }]
      },
    }, googleCalendarController.disconnect);
  });
}
