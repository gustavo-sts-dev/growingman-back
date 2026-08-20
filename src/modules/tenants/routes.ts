import { FastifyInstance } from 'fastify';
import { tenantController } from './controllers/tenant.controller';

export async function tenantRoutes(app: FastifyInstance) {
  app.post('/onboarding', tenantController.onboarding);
  app.get('/my', { onRequest: [app.authenticate] }, tenantController.getMyTenant);
  // Mensalidade da barbearia: base + adicional por profissional ativo.
  app.get('/my/subscription', { onRequest: [app.authenticate] }, tenantController.getMySubscription);
  app.patch('/my', { onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])] }, tenantController.updateMyTenant);
  app.get('/:slug', tenantController.getBySlug);
}
