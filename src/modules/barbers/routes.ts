import { FastifyInstance } from 'fastify';
import { barberController } from './controllers/barber.controller';
import { createBarberSchema, updateBarberSchema, barberFilterSchema, barberIdParamSchema } from './schemas/barber.schema';

export async function barberRoutes(app: FastifyInstance) {

  // Public Routes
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

  // Rota pública para callback do Google (autenticação via state param)
  /* app.get('/google-calendar/callback', {
    schema: {
      tags: ['Google Calendar'],
      summary: 'Google Calendar OAuth callback',
    },
  }, googleCalendarController.handleCallback); */

  // Protected Routes (Admin only)
  app.get('/:barberId/stats', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Barbers'],
      summary: 'Get barber statistics (Admin only)',
      params: barberIdParamSchema,
      security: [{ bearerAuth: [] }],
    },
  }, barberController.getStats as any);

  app.post('/', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Barbers'],
      summary: 'Create a new barber (Admin only)',
      body: createBarberSchema,
      security: [{ bearerAuth: [] }],
    },
  }, barberController.create as any);

  app.put('/:barberId', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Barbers'],
      summary: 'Update a barber (Admin only)',
      params: barberIdParamSchema,
      body: updateBarberSchema,
      security: [{ bearerAuth: [] }],
    },
  }, barberController.update as any);

  app.delete('/:barberId', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Barbers'],
      summary: 'Delete a barber (Admin only)',
      params: barberIdParamSchema,
      security: [{ bearerAuth: [] }],
    },
  }, barberController.delete as any);

  // Google Calendar routes (require authentication)
  /* app.get('/google-calendar/auth-url', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Google Calendar'],
      summary: 'Get Google Calendar OAuth URL',
      security: [{ bearerAuth: [] }]
    },
  }, googleCalendarController.getAuthUrl);

  app.get('/google-calendar/status', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Google Calendar'],
      summary: 'Get Google Calendar connection status',
      security: [{ bearerAuth: [] }]
    },
  }, googleCalendarController.getStatus);

  app.delete('/google-calendar/disconnect', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Google Calendar'],
      summary: 'Disconnect Google Calendar',
      security: [{ bearerAuth: [] }]
    },
  }, googleCalendarController.disconnect); */
}
