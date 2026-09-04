import { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { whatsappConnectionService } from '../services/whatsapp-connection.service';
import { requireTenantId } from '../../../shared/utils/require-tenant';
import { conectarSchema } from '../schemas/whatsapp.schema';

export class WhatsappController {
  async status(req: FastifyRequest, reply: FastifyReply) {
    // SEC: o tenant sai do token. Ninguém consulta — nem conecta — o WhatsApp de
    // outra barbearia mandando o id na URL, porque não existe id na URL.
    const tenantId = requireTenantId(req);
    return reply.send(await whatsappConnectionService.status(tenantId));
  }

  async conectar(
    req: FastifyRequest<{ Body: z.infer<typeof conectarSchema> }>,
    reply: FastifyReply,
  ) {
    const tenantId = requireTenantId(req);
    const phone = req.body?.phone?.trim() || undefined;
    return reply.send(await whatsappConnectionService.conectar(tenantId, phone));
  }

  async desconectar(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = requireTenantId(req);
    await whatsappConnectionService.desconectar(tenantId);
    return reply.status(204).send();
  }
}

export const whatsappController = new WhatsappController();
