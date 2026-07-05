import { FastifyInstance } from 'fastify';
import { dashboardController } from './controllers/dashboard.controller';

export async function dashboardRoutes(app: FastifyInstance) {
  app.get('/overview', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'BARBER'])],
    schema: {
      tags: ['Dashboard'],
      summary: 'Get system overview stats',
      security: [{ bearerAuth: [] }]
    }
  }, dashboardController.getOverview as any);

  app.get('/revenue-series', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'BARBER'])],
    schema: {
      tags: ['Dashboard'],
      summary: 'Get revenue & bookings series (last 7 days)',
      security: [{ bearerAuth: [] }]
    }
  }, dashboardController.getRevenueSeries as any);

  app.get('/my-stats', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'BARBER'])],
    schema: {
      tags: ['Dashboard'],
      summary: 'Get the authenticated barber own performance stats',
      security: [{ bearerAuth: [] }]
    }
  }, dashboardController.getMyStats as any);
}
