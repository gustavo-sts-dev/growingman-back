import { FastifyInstance } from 'fastify';
import { barberController } from './controllers/barber.controller';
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
