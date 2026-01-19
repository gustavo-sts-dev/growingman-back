
import { FastifyRequest, FastifyReply } from 'fastify';
import { blockedSlotService } from '../services/blocked-slot.service';

export class BlockedSlotController {
  async create(req: FastifyRequest, reply: FastifyReply) {
    const data = req.body as any;
    // Assuming user ID is attached to request (need to verify auth middleware usage)
    // If not, we might need to pass it differently. 
    // In strict Clean Arch, controller extracts user from request.
    const user: any = req.user;

    // Fallback if req.user is string or object. 
    // Usually req.user.id or req.user._id
    const userId = user?.id || user?._id;

    const result = await blockedSlotService.create(data, userId);
    return reply.status(201).send(result);
  }

  async list(req: FastifyRequest, reply: FastifyReply) {
    const filters = req.query as any;
    const result = await blockedSlotService.list(filters);
    return reply.send(result);
  }

  async delete(req: FastifyRequest, reply: FastifyReply) {
    const { id } = req.params as { id: string };
    await blockedSlotService.delete(id);
    return reply.status(204).send();
  }
}

export const blockedSlotController = new BlockedSlotController();
