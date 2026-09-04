import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { adminController } from './controllers/admin.controller';

/**
 * Rotas do painel da plataforma.
 *
 * O guard de SUPERADMIN é a ÚNICA barreira aqui: o repositório usa `prismaBase`
 * e portanto ignora o isolamento por tenant. Nenhuma rota deste arquivo pode
 * ficar sem `app.authorize(['SUPERADMIN'])`.
 */
export async function adminRoutes(app: FastifyInstance) {
  const guard = { onRequest: [app.authenticate, app.authorize(['SUPERADMIN'])] };

  app.get('/overview', guard, adminController.getOverview);
  app.get('/tenants', guard, adminController.listTenants);

  // Liga o agente de IA de uma barbearia (0 desliga). O teto protege contra
  // digitar um zero a mais: 10.000 conversas a ~R$0,10 seriam R$1.000 de custo
  // num add-on de R$30.
  app.patch('/tenants/:tenantId/ai-quota', {
    ...guard,
    schema: {
      tags: ['Admin'],
      summary: 'Define a cota mensal de conversas de IA da barbearia',
      params: z.object({ tenantId: z.string().uuid() }),
      body: z.object({ quota: z.coerce.number().int().min(0).max(5000) }),
      security: [{ bearerAuth: [] }],
    },
  }, adminController.setAiQuota as any);
}
