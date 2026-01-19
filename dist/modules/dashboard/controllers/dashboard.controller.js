"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.overviewQuerySchema = exports.barberStatsQuerySchema = exports.dashboardController = exports.DashboardController = void 0;
const dashboard_service_1 = require("../services/dashboard.service");
const zod_1 = require("zod");
const overviewQuerySchema = zod_1.z.object({
    timeRange: zod_1.z
        .enum(["hoje", "semana", "mes", "trimestre", "semestre", "ano"])
        .optional()
        .default("mes"),
    barberId: zod_1.z.string().optional(),
});
exports.overviewQuerySchema = overviewQuerySchema;
const barberStatsQuerySchema = zod_1.z.object({
    page: zod_1.z.coerce.number().default(1),
    limit: zod_1.z.coerce.number().default(10),
    search: zod_1.z.string().optional(),
    status: zod_1.z.enum(["all", "active", "inactive"]).default("all"),
});
exports.barberStatsQuerySchema = barberStatsQuerySchema;
class DashboardController {
    async getOverview(req, reply) {
        const query = req.query;
        let { timeRange, barberId } = query;
        // Authorization Check: Non-admins can only see their own data
        const user = req.user;
        // Explicitly check for admin role. If not admin, force their own ID.
        // Assuming user.id or user._id is available.
        if (user && user.role !== 'admin') {
            barberId = user.id || user._id;
        }
        // If admin didn't send barberId (or sent empty string), it remains undefined (Show All)
        // If admin SENT a barberId, it is used.
        const result = await dashboard_service_1.dashboardService.getOverviewStats(timeRange, barberId);
        return reply.send(result);
    }
    async getBarberStats(req, reply) {
        const result = await dashboard_service_1.dashboardService.getBarberStats(req.query);
        return reply.send(result);
    }
}
exports.DashboardController = DashboardController;
exports.dashboardController = new DashboardController();
