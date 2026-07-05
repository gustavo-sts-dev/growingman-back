import { FastifyReply, FastifyRequest } from 'fastify';
import { crmService } from '../services/crm.service';
import { requireTenantId } from '../../../shared/utils/require-tenant';

export class CrmController {
  async listClients(
    req: FastifyRequest<{ Querystring: { page?: string; limit?: string } }>,
    reply: FastifyReply,
  ) {
    const tenantId = requireTenantId(req);

    const page = Number(req.query?.page) || undefined;
    const limit = Number(req.query?.limit) || undefined;

    const { clients, pagination } = await crmService.listClients(tenantId, { page, limit });

    // Contrato de corpo preservado (`{ clients }`); metadados de paginação vão em
    // headers para não quebrar quem já consome o array de clientes.
    reply.header('X-Total-Count', String(pagination.total));
    reply.header('X-Total-Pages', String(pagination.totalPages));
    reply.header('X-Page', String(pagination.page));
    reply.header('X-Limit', String(pagination.limit));

    return reply.send({ clients });
  }
}

export const crmController = new CrmController();
