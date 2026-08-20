
import { FastifyRequest, FastifyReply } from 'fastify';
import { blockedSlotService } from '../services/blocked-slot.service';
import { requireTenantId, requireUserId } from '../../../shared/utils/require-tenant';
import type { BlockedSlotFilterInput, CreateBlockedSlotInput } from '../schemas/blocked-slot.schema';

function actorFrom(req: FastifyRequest) {
  return {
    userId: requireUserId(req),
    tenantId: requireTenantId(req),
    role: req.user.role,
  };
}

export class BlockedSlotController {
  async create(req: FastifyRequest, reply: FastifyReply) {
    const data = req.body as CreateBlockedSlotInput;
    const result = await blockedSlotService.create(data, actorFrom(req));
    return reply.status(201).send(result);
  }

  async list(req: FastifyRequest, reply: FastifyReply) {
    const filters = req.query as BlockedSlotFilterInput;
    const result = await blockedSlotService.list(filters, actorFrom(req));
    return reply.send(result);
  }

  async delete(req: FastifyRequest, reply: FastifyReply) {
    const { id } = req.params as { id: string };
    await blockedSlotService.delete(id, actorFrom(req));
    return reply.status(204).send();
  }
}

export const blockedSlotController = new BlockedSlotController();
