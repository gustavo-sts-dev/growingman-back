import { FastifyInstance } from 'fastify';
import { dashboardController, barberStatsQuerySchema, overviewQuerySchema } from './controllers/dashboard.controller';

export async function dashboardRoutes(app: FastifyInstance) {
  app.register(async (protectedRoutes) => {
    protectedRoutes.addHook('onRequest', app.authenticate);

    protectedRoutes.get('/overview', {
      schema: {
        tags: ['Dashboard'],
        summary: 'Get system overview stats',
        querystring: overviewQuerySchema,
        security: [{ bearerAuth: [] }]
      }
    }, dashboardController.getOverview);

    protectedRoutes.get('/barbers', {
      schema: {
        tags: ['Dashboard'],
        summary: 'Get rich stats per barber',
        querystring: barberStatsQuerySchema,
        security: [{ bearerAuth: [] }]
      }
    }, dashboardController.getBarberStats);
  });
}
