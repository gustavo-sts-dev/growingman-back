import { FastifyReply, FastifyRequest } from "fastify";
import { dashboardService } from "../services/dashboard.service";
import { z } from "zod";

const overviewQuerySchema = z.object({
  timeRange: z
    .enum(["hoje", "semana", "mes", "trimestre", "semestre", "ano"])
    .optional()
    .default("mes"),
  barberId: z.string().optional(),
});

const barberStatsQuerySchema = z.object({
  page: z.coerce.number().default(1),
  limit: z.coerce.number().default(10),
  search: z.string().optional(),
  status: z.enum(["all", "active", "inactive"]).default("all"),
});

export class DashboardController {
  async getOverview(
    req: FastifyRequest<{ Querystring: z.infer<typeof overviewQuerySchema> }>,
    reply: FastifyReply,
  ) {
    const query = req.query;
    let { timeRange, barberId } = query;

    // Authorization Check: Non-admins can only see their own data
    const user = (req as any).user;

    // Explicitly check for admin role. If not admin, force their own ID.
    // Assuming user.id or user._id is available.
    if (user && user.role !== 'admin') {
      barberId = user.id || user._id;
    }

    // If admin didn't send barberId (or sent empty string), it remains undefined (Show All)
    // If admin SENT a barberId, it is used.

    const result = await dashboardService.getOverviewStats(timeRange as any, barberId);
    return reply.send(result);
  }

  async getBarberStats(
    req: FastifyRequest<{
      Querystring: z.infer<typeof barberStatsQuerySchema>;
    }>,
    reply: FastifyReply,
  ) {
    const result = await dashboardService.getBarberStats(req.query);
    return reply.send(result);
  }
}

export const dashboardController = new DashboardController();
export { barberStatsQuerySchema, overviewQuerySchema };
