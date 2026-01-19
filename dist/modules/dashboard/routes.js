"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dashboardRoutes = dashboardRoutes;
const dashboard_controller_1 = require("./controllers/dashboard.controller");
async function dashboardRoutes(app) {
    app.register(async (protectedRoutes) => {
        protectedRoutes.addHook('onRequest', app.authenticate);
        protectedRoutes.get('/overview', {
            schema: {
                tags: ['Dashboard'],
                summary: 'Get system overview stats',
                querystring: dashboard_controller_1.overviewQuerySchema,
                security: [{ bearerAuth: [] }]
            }
        }, dashboard_controller_1.dashboardController.getOverview);
        protectedRoutes.get('/barbers', {
            schema: {
                tags: ['Dashboard'],
                summary: 'Get rich stats per barber',
                querystring: dashboard_controller_1.barberStatsQuerySchema,
                security: [{ bearerAuth: [] }]
            }
        }, dashboard_controller_1.dashboardController.getBarberStats);
    });
}
