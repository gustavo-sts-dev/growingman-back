import { FastifyReply, FastifyRequest } from 'fastify';
import { serviceService } from '../services/service.service';
import { createServiceSchema, updateServiceSchema, serviceFilterSchema } from '../schemas/service.schema';
import { z } from 'zod';
import { AppError } from '../../../shared/errors/AppError';
import { resolveOptionalTenantId } from '../../../shared/utils/resolve-tenant';
import { requireTenantId } from '../../../shared/utils/require-tenant';

export class ServiceController {
  async getAll(req: FastifyRequest<{ Querystring: z.infer<typeof serviceFilterSchema> & { tenantId?: string } }>, reply: FastifyReply) {
    const filters = req.query as any;

    const tenantId = resolveOptionalTenantId(req, filters.tenantId);

    if (!tenantId) {
      throw new AppError('Tenant ID é obrigatório', 400);
    }

    const services = await serviceService.getAll(tenantId, filters);
    return reply.send(services);
  }

  /** Vitrine de produtos da página pública de agendamento. */
  async getProducts(req: FastifyRequest<{ Querystring: { tenantId?: string } }>, reply: FastifyReply) {
    const tenantId = resolveOptionalTenantId(req, req.query.tenantId);
    if (!tenantId) {
      throw new AppError('Tenant ID é obrigatório', 400);
    }
    return reply.send(await serviceService.getPublicProducts(tenantId));
  }

  async getById(req: FastifyRequest<{ Params: { serviceId: string }; Querystring: { tenantId?: string } }>, reply: FastifyReply) {
    const { serviceId } = req.params;
    const tenantId = resolveOptionalTenantId(req, req.query.tenantId);

    if (!tenantId) {
      throw new AppError('Tenant ID é obrigatório', 400);
    }

    const service = await serviceService.getById(serviceId, tenantId);
    return reply.send(service);
  }

  async create(req: FastifyRequest<{ Body: z.infer<typeof createServiceSchema> }>, reply: FastifyReply) {
    const tenantId = requireTenantId(req);

    const service = await serviceService.create(tenantId, req.body);
    return reply.code(201).send(service);
  }

  async update(req: FastifyRequest<{ Params: { serviceId: string }; Body: z.infer<typeof updateServiceSchema> }>, reply: FastifyReply) {
    const { serviceId } = req.params;
    const tenantId = requireTenantId(req);

    const service = await serviceService.update(serviceId, tenantId, req.body);
    return reply.send(service);
  }

  async delete(req: FastifyRequest<{ Params: { serviceId: string } }>, reply: FastifyReply) {
    const { serviceId } = req.params;
    const tenantId = requireTenantId(req);

    const { softDeleted } = await serviceService.delete(serviceId, tenantId);

    // Soft-delete: o serviço tinha histórico e foi apenas desativado.
    if (softDeleted) {
      return reply.code(200).send({
        deactivated: true,
        message: 'Serviço possui histórico de agendamentos e foi desativado em vez de excluído.',
      });
    }

    return reply.code(204).send();
  }
}

export const serviceController = new ServiceController();
