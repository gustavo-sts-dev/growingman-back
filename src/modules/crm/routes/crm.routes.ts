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

  // Só TENANT_ADMIN: editar um cadastro errado é rotina de balcão, remover é
  // irreversível para quem não tem histórico. Mesmo critério do DELETE de
  // serviços. Rate limit menor pelo mesmo motivo.
  app.delete('/clients/:clientId', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    config: {
      rateLimit: {
        max: 20,
        timeWindow: '1 minute'
      }
    },
    schema: {
      tags: ['CRM'],
      summary: 'Delete a client (anonymizes when there is booking history)',
      params: clientIdParamSchema,
      security: [{ bearerAuth: [] }]
    }
  }, crmController.deleteClient as any);
}
