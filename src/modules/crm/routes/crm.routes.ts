import { FastifyInstance } from 'fastify';
import { crmController } from '../controllers/crm.controller';

export async function crmRoutes(app: FastifyInstance) {
  app.get('/clients', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'RECEPTIONIST'])],
    config: {
      rateLimit: {
        max: 60,
        timeWindow: '1 minute'
      }
    },
    schema: {
      tags: ['CRM'],
      summary: 'List all clients for CRM',
      security: [{ bearerAuth: [] }]
    }
  }, crmController.listClients as any);
}
