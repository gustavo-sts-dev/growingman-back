"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.auditLogRoutes = auditLogRoutes;
const audit_log_controller_1 = require("./controllers/audit-log.controller");
async function auditLogRoutes(app) {
    app.register(async (protectedRoutes) => {
        protectedRoutes.addHook('onRequest', app.authenticate);
        protectedRoutes.get('/', {
            schema: {
                tags: ['Audit Logs'],
                summary: 'Get system audit logs (Admin)',
                querystring: audit_log_controller_1.auditLogFilterSchema,
                security: [{ bearerAuth: [] }]
            }
        }, audit_log_controller_1.auditLogController.list);
    });
}
