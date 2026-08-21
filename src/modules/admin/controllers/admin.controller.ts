import { FastifyRequest, FastifyReply } from 'fastify';
import { adminService } from '../services/admin.service';

/**
 * Painel da plataforma. Toda rota daqui lê dados de TODAS as barbearias e
 * exige SUPERADMIN — ver o guard em routes.ts.
 */
class AdminController {
  getOverview = async (_req: FastifyRequest, reply: FastifyReply) => {
    return reply.send(await adminService.getOverview());
  };

  listTenants = async (_req: FastifyRequest, reply: FastifyReply) => {
    return reply.send(await adminService.listTenants());
  };
}

export const adminController = new AdminController();
