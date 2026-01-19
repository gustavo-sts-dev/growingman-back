import { auditLogRepository } from '../repositories/audit-log.repository';

export class AuditLogService {
  async log(data: {
    action: string;
    userId?: string;
    ipAddress: string;
    userAgent?: string;
    endpoint?: string;
    method?: string;
    status: 'success' | 'failed' | 'blocked';
    details?: any;
    severity?: 'low' | 'medium' | 'high' | 'critical';
  }) {
    // Fire and forget usually, but here we await to ensure it's saved.
    // In high throughput, this might be pushed to a queue.
    try {
      await auditLogRepository.create(data as any);
    } catch (error) {
      console.error('Failed to write audit log:', error);
    }
  }

  async getLogs(filters: any) {
    const { page, limit, ...queryFilters } = filters;
    const skip = (page - 1) * limit;
    const result = await auditLogRepository.findAll(queryFilters, { skip, limit });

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

export const auditLogService = new AuditLogService();
