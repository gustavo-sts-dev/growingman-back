import { FastifyReply, FastifyRequest } from 'fastify';
import { crmService } from '../services/crm.service';
import { AppError } from '../../../shared/errors/AppError';

export class CrmController {
  async listClients(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = (req.user as any)?.tenantId;
    if (!tenantId) throw new AppError('Acesso não autorizado', 401);

    const clients = await crmService.listClients(tenantId);
    return reply.send({ clients });
  }
}

export const crmController = new CrmController();
