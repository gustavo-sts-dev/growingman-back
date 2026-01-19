"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.auditLogFilterSchema = exports.auditLogController = exports.AuditLogController = void 0;
const audit_log_service_1 = require("../services/audit-log.service");
const zod_1 = require("zod");
const auditLogFilterSchema = zod_1.z.object({
    page: zod_1.z.coerce.number().default(1),
    limit: zod_1.z.coerce.number().default(20),
    userId: zod_1.z.string().optional(),
    action: zod_1.z.string().optional(),
    status: zod_1.z.enum(['success', 'failed', 'blocked']).optional(),
    severity: zod_1.z.enum(['low', 'medium', 'high', 'critical']).optional()
});
exports.auditLogFilterSchema = auditLogFilterSchema;
class AuditLogController {
    async list(req, reply) {
        const result = await audit_log_service_1.auditLogService.getLogs(req.query);
        return reply.send(result);
    }
}
exports.AuditLogController = AuditLogController;
exports.auditLogController = new AuditLogController();
