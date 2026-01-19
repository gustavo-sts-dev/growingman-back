import { FastifyInstance } from 'fastify';
import { barberController } from './controllers/barber.controller';
import { createBarberSchema, updateBarberSchema, barberFilterSchema, barberIdParamSchema } from './schemas/barber.schema';

export async function barberRoutes(app: FastifyInstance) {
  // Public Routes (if needed, e.g. listing barbers for booking)
  // Currently protecting everything as requested or standard practice for admin panel.
  // Actually, listing barbers might need to be public for customers? 
  // Let's protect management routes.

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

  // Protected Management Routes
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
  });
}
