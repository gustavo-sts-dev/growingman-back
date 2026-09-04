import { FastifyReply, FastifyRequest } from 'fastify';
import { crmService } from '../services/crm.service';
import { requireTenantId } from '../../../shared/utils/require-tenant';
import { updateClientSchema } from '../schemas/crm.schema';
import { z } from 'zod';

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

  async updateClient(
    req: FastifyRequest<{
      Params: { clientId: string };
      Body: z.infer<typeof updateClientSchema>;
    }>,
    reply: FastifyReply,
  ) {
    // SEC: o tenant vem do token, nunca do corpo ou da URL. É o que impede
    // editar o cliente de outra barbearia mandando o id certo.
    const tenantId = requireTenantId(req);

    const cliente = await crmService.updateClient(tenantId, req.params.clientId, {
      name: req.body.name,
      phone: req.body.phone ?? null,
      email: req.body.email ?? null,
    });

    return reply.send(cliente);
  }

  async deleteClient(
    req: FastifyRequest<{ Params: { clientId: string } }>,
    reply: FastifyReply,
  ) {
    // SEC: idem updateClient — o tenant sai do token, nunca da URL.
    const tenantId = requireTenantId(req);

    const { anonymized } = await crmService.deleteClient(tenantId, req.params.clientId);

    // 200 com o desfecho, e não 204: a UI precisa saber se o cadastro sumiu ou
    // se foi preservado anonimizado para dizer a coisa certa ao usuário.
    return reply.send({ anonymized });
  }
}

export const crmController = new CrmController();
