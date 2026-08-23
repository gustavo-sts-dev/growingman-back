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

  // Só TENANT_ADMIN: a tela compara profissionais entre si.
  app.get('/analytics', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Dashboard'],
      summary: 'Analytics detalhado com filtros de período, profissional e serviço',
      security: [{ bearerAuth: [] }]
    }
  }, dashboardController.getAnalytics as any);

  app.get('/my-stats', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'BARBER'])],
    schema: {
      tags: ['Dashboard'],
      summary: 'Get the authenticated barber own performance stats',
      security: [{ bearerAuth: [] }]
    }
  }, dashboardController.getMyStats as any);
}
