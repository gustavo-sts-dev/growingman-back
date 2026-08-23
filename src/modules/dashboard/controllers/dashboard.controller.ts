import { FastifyReply, FastifyRequest } from "fastify";
import { dashboardService } from "../services/dashboard.service";
import { analyticsService } from "../services/analytics.service";
import { analyticsQuerySchema } from "../schemas/analytics.schema";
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

  /**
   * Página de análise: todos os cortes de uma vez, para um período filtrado.
   *
   * Restrita ao DONO na rota. Aqui não há o fallback "se é BARBER, filtra por
   * ele mesmo" que existe nos outros endpoints: esta tela compara profissionais
   * entre si, então entregá-la a um funcionário mostraria o faturamento dos
   * colegas, e o filtro por si mesmo esvaziaria metade dos gráficos.
   */
  async getAnalytics(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = requireTenantId(req);
    const query = analyticsQuerySchema.parse(req.query);

    return reply.send(await analyticsService.getAnalytics(tenantId, query));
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
