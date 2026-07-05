import { FastifyInstance } from 'fastify';
import { tenantController } from './controllers/tenant.controller';

export async function tenantRoutes(app: FastifyInstance) {
  app.post('/onboarding', tenantController.onboarding);
  app.get('/my', { onRequest: [app.authenticate] }, tenantController.getMyTenant);
  app.patch('/my', { onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])] }, tenantController.updateMyTenant);
  app.get('/:slug', tenantController.getBySlug);
}
