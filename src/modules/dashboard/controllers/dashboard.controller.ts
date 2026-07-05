import { FastifyReply, FastifyRequest } from "fastify";
import { dashboardService } from "../services/dashboard.service";
import { barberService } from "../../barbers/services/barber.service";
import { requireTenantId, requireUserId } from "../../../shared/utils/require-tenant";

export class DashboardController {
  async getOverview(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = requireTenantId(req);
    const barberId = req.user.role === 'BARBER' ? req.user.sub : undefined;

    const result = await dashboardService.getOverviewStats(tenantId, barberId);
    return reply.send(result);
  }

  async getRevenueSeries(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = requireTenantId(req);
    const barberId = req.user.role === 'BARBER' ? req.user.sub : undefined;

    const result = await dashboardService.getRevenueSeries(tenantId, 7, barberId);
    return reply.send(result);
  }

  /** Desempenho do próprio barbeiro autenticado (não precisa de ID na URL). */
  async getMyStats(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = requireTenantId(req);
    const userId = requireUserId(req);

    const result = await barberService.getStats(userId, tenantId);
    return reply.send(result);
  }
}

export const dashboardController = new DashboardController();
