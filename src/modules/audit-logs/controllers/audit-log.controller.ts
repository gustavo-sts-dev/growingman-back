import { FastifyReply, FastifyRequest } from 'fastify';
import { auditLogService } from '../services/audit-log.service';
import { z } from 'zod';

const auditLogFilterSchema = z.object({
  page: z.coerce.number().default(1),
  limit: z.coerce.number().default(20),
  userId: z.string().optional(),
  action: z.string().optional(),
  status: z.enum(['success', 'failed', 'blocked']).optional(),
  severity: z.enum(['low', 'medium', 'high', 'critical']).optional()
});

export class AuditLogController {
  async list(req: FastifyRequest<{ Querystring: z.infer<typeof auditLogFilterSchema> }>, reply: FastifyReply) {
    const result = await auditLogService.getLogs(req.query);
    return reply.send(result);
  }
}

export const auditLogController = new AuditLogController();
export { auditLogFilterSchema };
