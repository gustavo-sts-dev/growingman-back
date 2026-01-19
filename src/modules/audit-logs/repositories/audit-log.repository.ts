import { AuditLog, IAuditLog } from '../models/audit-log.model';

export class AuditLogRepository {
  async create(data: Partial<IAuditLog>) {
    return await AuditLog.create(data);
  }

  async findAll(filters: any = {}, pagination: { skip?: number, limit?: number } = {}) {
    const query: any = {};
    if (filters.userId) query.userId = filters.userId;
    if (filters.action) query.action = filters.action;
    if (filters.status) query.status = filters.status;
    if (filters.severity) query.severity = filters.severity;

    const findQuery = AuditLog.find(query)
      .populate('userId', 'fullName email') // Populate basic user info
      .sort({ createdAt: -1 });

    if (pagination.skip !== undefined) findQuery.skip(pagination.skip);
    if (pagination.limit !== undefined) findQuery.limit(pagination.limit);

    const [data, total] = await Promise.all([
      findQuery,
      AuditLog.countDocuments(query)
    ]);

    return { data, total };
  }
}

export const auditLogRepository = new AuditLogRepository();
