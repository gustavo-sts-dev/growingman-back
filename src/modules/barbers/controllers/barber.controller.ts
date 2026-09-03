import { FastifyReply, FastifyRequest } from 'fastify';
import { barberService } from '../services/barber.service';
import { createBarberSchema, updateBarberSchema, barberFilterSchema, selfBarberSchema } from '../schemas/barber.schema';
import { z } from 'zod';
import { AppError } from '../../../shared/errors/AppError';
import { resolveOptionalTenantId } from '../../../shared/utils/resolve-tenant';
import { requireTenantId, requireUserId } from '../../../shared/utils/require-tenant';

export class BarberController {
  async list(req: FastifyRequest<{ Querystring: z.infer<typeof barberFilterSchema> & { tenantId?: string } }>, reply: FastifyReply) {
    const filters = req.query as any;

    const tenantId = resolveOptionalTenantId(req, filters.tenantId);

    if (!tenantId) {
      throw new AppError('Tenant ID é obrigatório', 400);
    } 
    
    const result = await barberService.getAll(tenantId, filters);
    return reply.send(result);
  }

  async getById(req: FastifyRequest<{ Params: { barberId: string }; Querystring: { tenantId?: string } }>, reply: FastifyReply) {
    const { barberId } = req.params;
    const tenantId = resolveOptionalTenantId(req, req.query.tenantId);

    if (!tenantId) throw new AppError('Tenant ID é obrigatório', 400);

    const result = await barberService.getById(barberId, tenantId);
    return reply.send(result);
  }

  async getStats(req: FastifyRequest<{ Params: { barberId: string }; Querystring: { startDate?: string; endDate?: string } }>, reply: FastifyReply) {
    const { barberId } = req.params;
    const tenantId = requireTenantId(req);

    const { startDate, endDate } = req.query;
    const result = await barberService.getStats(barberId, tenantId, startDate, endDate);
    return reply.send(result);
  }

  async create(req: FastifyRequest<{ Body: z.infer<typeof createBarberSchema> }>, reply: FastifyReply) {
    const tenantId = requireTenantId(req);

    const result = await barberService.create(tenantId, req.body);
    return reply.code(201).send(result);
  }

  async update(req: FastifyRequest<{ Params: { barberId: string }; Body: z.infer<typeof updateBarberSchema> }>, reply: FastifyReply) {
    const { barberId } = req.params;
    const tenantId = requireTenantId(req);

    const result = await barberService.update(barberId, tenantId, req.body);
    return reply.send(result);
  }

  async delete(req: FastifyRequest<{ Params: { barberId: string } }>, reply: FastifyReply) {
    const { barberId } = req.params;
    const tenantId = requireTenantId(req);

    const { softDeleted } = await barberService.delete(barberId, tenantId);

    // Soft-delete: o barbeiro tinha histórico e foi apenas desativado.
    if (softDeleted) {
      return reply.code(200).send({
        deactivated: true,
        message: 'Barbeiro possui histórico de agendamentos/comissões e foi desativado em vez de excluído.',
      });
    }

    return reply.code(204).send();
  }

  /**
   * O dono passa a atender. `userId` vem do TOKEN, nunca do corpo: a rota é
   * "eu", e aceitar um id de fora deixaria um admin criar perfil para outra
   * pessoa por aqui — inclusive fugindo da cobrança, já que o dono é isento.
   */
  async enableSelf(req: FastifyRequest<{ Body: z.infer<typeof selfBarberSchema> }>, reply: FastifyReply) {
    const tenantId = requireTenantId(req);
    const userId = requireUserId(req);

    const result = await barberService.enableSelfAsBarber(
      userId,
      tenantId,
      req.body?.commissionPercentage,
    );
    return reply.code(201).send(result);
  }

  /** O dono deixa de atender. Some da agenda; a conta dele fica intacta. */
  async disableSelf(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = requireTenantId(req);
    const userId = requireUserId(req);

    const { softDeleted } = await barberService.disableSelfAsBarber(userId, tenantId);

    if (softDeleted) {
      return reply.code(200).send({
        deactivated: true,
        message: 'Você tem histórico de atendimentos e foi desativado como profissional, em vez de removido.',
      });
    }

    return reply.code(204).send();
  }
}

export const barberController = new BarberController();
