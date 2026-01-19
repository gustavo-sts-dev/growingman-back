import { FastifyReply, FastifyRequest } from 'fastify';
import { serviceService } from '../services/service.service';
import { createServiceSchema, updateServiceSchema, serviceFilterSchema } from '../schemas/service.schema';
import { z } from 'zod';

export class ServiceController {
  async getAll(req: FastifyRequest<{ Querystring: z.infer<typeof serviceFilterSchema> }>, reply: FastifyReply) {
    const filters = req.query as any; // Cast because validation happens in route
    const services = await serviceService.getAll(filters);
    return reply.send(services);
  }

  async getById(req: FastifyRequest<{ Params: { serviceId: string } }>, reply: FastifyReply) {
    const { serviceId } = req.params;
    const service = await serviceService.getById(serviceId);
    return reply.send(service);
  }

  async create(req: FastifyRequest<{ Body: z.infer<typeof createServiceSchema> }>, reply: FastifyReply) {
    const service = await serviceService.create(req.body);
    return reply.code(201).send(service);
  }

  async update(req: FastifyRequest<{ Params: { serviceId: string }; Body: z.infer<typeof updateServiceSchema> }>, reply: FastifyReply) {
    const { serviceId } = req.params;
    const service = await serviceService.update(serviceId, req.body);
    return reply.send(service);
  }

  async delete(req: FastifyRequest<{ Params: { serviceId: string } }>, reply: FastifyReply) {
    const { serviceId } = req.params;
    await serviceService.delete(serviceId);
    return reply.code(204).send();
  }
}

export const serviceController = new ServiceController();
