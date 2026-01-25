import { FastifyReply, FastifyRequest } from 'fastify';
import { barberService } from '../services/barber.service';
import { createBarberSchema, updateBarberSchema, barberFilterSchema } from '../schemas/barber.schema';
import { z } from 'zod';

export class BarberController {
  async list(req: FastifyRequest<{ Querystring: z.infer<typeof barberFilterSchema> }>, reply: FastifyReply) {
    const result = await barberService.list(req.query);
    return reply.send(result);
  }

  async getById(req: FastifyRequest<{ Params: { barberId: string } }>, reply: FastifyReply) {
    const { barberId } = req.params;
    const result = await barberService.getById(barberId);
    return reply.send(result);
  }

  async getStats(req: FastifyRequest<{ Params: { barberId: string }; Querystring: { startDate?: string; endDate?: string } }>, reply: FastifyReply) {
    const { barberId } = req.params;
    const { startDate, endDate } = req.query;
    const result = await barberService.getStats(barberId, { startDate, endDate });
    return reply.send(result);
  }

  async create(req: FastifyRequest<{ Body: z.infer<typeof createBarberSchema> }>, reply: FastifyReply) {
    const result = await barberService.create(req.body);
    return reply.code(201).send(result);
  }

  async update(req: FastifyRequest<{ Params: { barberId: string }; Body: z.infer<typeof updateBarberSchema> }>, reply: FastifyReply) {
    const { barberId } = req.params;
    const currentUserId = req.user?.id;
    const result = await barberService.update(barberId, req.body, currentUserId);
    return reply.send(result);
  }

  async delete(req: FastifyRequest<{ Params: { barberId: string } }>, reply: FastifyReply) {
    const { barberId } = req.params;
    const currentUserId = req.user?.id;
    await barberService.delete(barberId, currentUserId);
    return reply.code(204).send();
  }
}

export const barberController = new BarberController();
