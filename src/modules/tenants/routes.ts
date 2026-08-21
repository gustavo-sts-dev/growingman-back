import { FastifyInstance } from 'fastify';
import { tenantController } from './controllers/tenant.controller';
import { tenantSlugParamsSchema } from './schemas/tenant.schema';

export async function tenantRoutes(app: FastifyInstance) {
  // Cadastro de barbearia. É rota pública e cara: roda bcrypt, conta tenants
  // para decidir a cortesia de lançamento e chama a API do Asaas. Sem limite
  // próprio ela caía só no global de 100/min — o bastante para queimar as vagas
  // gratuitas, torrar CPU no bcrypt e encher o banco de barbearia falsa.
  // Cadastro é ato humano e raro; 5/hora por IP não atrapalha ninguém de verdade.
  app.post(
    '/onboarding',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    tenantController.onboarding,
  );

  app.get('/my', { onRequest: [app.authenticate] }, tenantController.getMyTenant);
  // Mensalidade da barbearia: base + adicional por profissional ativo.
  app.get('/my/subscription', { onRequest: [app.authenticate] }, tenantController.getMySubscription);
  app.patch('/my', { onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])] }, tenantController.updateMyTenant);

  // O slug vem da URL pública, então é entrada não confiável como qualquer
  // outra: validar aqui evita consultar o banco com lixo e devolve 400 em vez
  // de deixar o erro nascer lá embaixo.
  app.get(
    '/:slug',
    { schema: { params: tenantSlugParamsSchema } },
    tenantController.getBySlug,
  );
}
