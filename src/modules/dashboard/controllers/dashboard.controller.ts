import { FastifyReply, FastifyRequest } from "fastify";
import { dashboardService } from "../services/dashboard.service";
import { barberService } from "../../barbers/services/barber.service";
import { AppError } from "../../../shared/errors/AppError";

export class DashboardController {
  async getOverview(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = (req.user as any)?.tenantId;
    const role = (req.user as any)?.role;
    const barberId = role === 'BARBER' ? (req.user as any)?.id : undefined;

    if (!tenantId) {
      throw new AppError('Acesso não autorizado', 401);
    }

    const result = await dashboardService.getOverviewStats(tenantId, barberId);
    return reply.send(result);
  }

  async getRevenueSeries(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = (req.user as any)?.tenantId;
    const role = (req.user as any)?.role;
    const barberId = role === 'BARBER' ? (req.user as any)?.id : undefined;

    if (!tenantId) {
      throw new AppError('Acesso não autorizado', 401);
    }

    const result = await dashboardService.getRevenueSeries(tenantId, 7, barberId);
    return reply.send(result);
  }

  /** Desempenho do próprio barbeiro autenticado (não precisa de ID na URL). */
  async getMyStats(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = (req.user as any)?.tenantId;
    const userId = (req.user as any)?.id;
    if (!tenantId || !userId) {
      throw new AppError('Acesso não autorizado', 401);
    }

    const result = await barberService.getStats(userId, tenantId);
    return reply.send(result);
  }
}

export const dashboardController = new DashboardController();
