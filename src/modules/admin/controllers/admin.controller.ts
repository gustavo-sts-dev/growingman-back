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

  setWhatsappAddon = async (
    req: FastifyRequest<{ Params: { tenantId: string }; Body: { enabled: boolean } }>,
    reply: FastifyReply,
  ) => {
    return reply.send(
      await adminService.setWhatsappAddon(req.params.tenantId, req.body.enabled),
    );
  };

  setAiQuota = async (
    req: FastifyRequest<{ Params: { tenantId: string }; Body: { quota: number } }>,
    reply: FastifyReply,
  ) => {
    return reply.send(await adminService.setAiQuota(req.params.tenantId, req.body.quota));
  };
}

export const adminController = new AdminController();
