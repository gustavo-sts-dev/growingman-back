import { FastifyInstance } from 'fastify';
import { crmController } from '../controllers/crm.controller';
import { updateClientSchema, clientIdParamSchema } from '../schemas/crm.schema';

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

  // Corrigir cadastro é ação de balcão: mesmo público que já enxerga a lista.
  // BARBER fica de fora de propósito — ele vê o próprio dia, não o cadastro de
  // toda a base.
  app.put('/clients/:clientId', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'RECEPTIONIST'])],
    config: {
      rateLimit: {
        max: 30,
        timeWindow: '1 minute'
      }
    },
    schema: {
      tags: ['CRM'],
      summary: 'Update a client record',
      params: clientIdParamSchema,
      body: updateClientSchema,
      security: [{ bearerAuth: [] }]
    }
  }, crmController.updateClient as any);
}
