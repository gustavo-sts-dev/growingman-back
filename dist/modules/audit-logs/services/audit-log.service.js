"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.auditLogService = exports.AuditLogService = void 0;
const audit_log_repository_1 = require("../repositories/audit-log.repository");
class AuditLogService {
    async log(data) {
        // Fire and forget usually, but here we await to ensure it's saved.
        // In high throughput, this might be pushed to a queue.
        try {
            await audit_log_repository_1.auditLogRepository.create(data);
        }
        catch (error) {
            console.error('Failed to write audit log:', error);
        }
    }
    async getLogs(filters) {
        const { page, limit, ...queryFilters } = filters;
        const skip = (page - 1) * limit;
        const result = await audit_log_repository_1.auditLogRepository.findAll(queryFilters, { skip, limit });
        return {
            logs: result.data,
            pagination: {
                current: page,
                pages: Math.ceil(result.total / limit),
                total: result.total,
                limit
            }
        };
    }
}
exports.AuditLogService = AuditLogService;
exports.auditLogService = new AuditLogService();
