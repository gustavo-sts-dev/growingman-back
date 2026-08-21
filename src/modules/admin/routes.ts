import { FastifyInstance } from 'fastify';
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
}
