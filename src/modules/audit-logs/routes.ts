import { FastifyInstance } from 'fastify';
import { auditLogController, auditLogFilterSchema } from './controllers/audit-log.controller';

export async function auditLogRoutes(app: FastifyInstance) {
  app.register(async (protectedRoutes) => {
    protectedRoutes.addHook('onRequest', app.authenticate);

    protectedRoutes.get('/', {
      schema: {
        tags: ['Audit Logs'],
        summary: 'Get system audit logs (Admin)',
        querystring: auditLogFilterSchema,
        security: [{ bearerAuth: [] }]
      }
    }, auditLogController.list);
  });
}
