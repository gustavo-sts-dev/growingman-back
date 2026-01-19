"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.auditLogRepository = exports.AuditLogRepository = void 0;
const audit_log_model_1 = require("../models/audit-log.model");
class AuditLogRepository {
    async create(data) {
        return await audit_log_model_1.AuditLog.create(data);
    }
    async findAll(filters = {}, pagination = {}) {
        const query = {};
        if (filters.userId)
            query.userId = filters.userId;
        if (filters.action)
            query.action = filters.action;
        if (filters.status)
            query.status = filters.status;
        if (filters.severity)
            query.severity = filters.severity;
        const findQuery = audit_log_model_1.AuditLog.find(query)
            .populate('userId', 'fullName email') // Populate basic user info
            .sort({ createdAt: -1 });
        if (pagination.skip !== undefined)
            findQuery.skip(pagination.skip);
        if (pagination.limit !== undefined)
            findQuery.limit(pagination.limit);
        const [data, total] = await Promise.all([
            findQuery,
            audit_log_model_1.AuditLog.countDocuments(query)
        ]);
        return { data, total };
    }
}
exports.AuditLogRepository = AuditLogRepository;
exports.auditLogRepository = new AuditLogRepository();
