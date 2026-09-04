import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { conversationLogService } from './services/conversation-log.service';
import { requireTenantId } from '../../shared/utils/require-tenant';

/**
 * Conversas do agente de atendimento. Montado em /api/ai.
 *
 * Somente leitura: ninguém edita o que foi dito. TENANT_ADMIN e RECEPTIONIST —
 * o mesmo público que já enxerga a base de clientes, porque é a mesma natureza
 * de dado e a mesma pessoa que atende quem liga perguntando "mas o robô me
 * disse que tinha vaga". BARBER fica de fora: ele vê o próprio dia, não o
 * histórico de atendimento da casa.
 *
 * O tenant vem sempre do token — não existe id de barbearia em rota nenhuma.
 */
export async function aiRoutes(app: FastifyInstance) {
  const guard = {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'RECEPTIONIST'])],
  };

  app.get('/conversations', {
    ...guard,
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    schema: {
      tags: ['IA'],
      summary: 'Lista as conversas do agente',
      querystring: z.object({
        page: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      }),
      security: [{ bearerAuth: [] }],
    },
  }, (async (req: any, reply: any) => {
    const tenantId = requireTenantId(req);
    const { conversas, pagination } = await conversationLogService.listar(tenantId, {
      page: req.query?.page,
      limit: req.query?.limit,
    });

    // Paginação em headers, como o CRM já faz — mantém o corpo sendo só a lista.
    reply.header('X-Total-Count', String(pagination.total));
    reply.header('X-Total-Pages', String(pagination.totalPages));
    return reply.send({ conversas });
  }) as any);

  app.get('/conversations/:id', {
    ...guard,
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    schema: {
      tags: ['IA'],
      summary: 'Transcrição de uma conversa',
      params: z.object({ id: z.string().uuid('Conversa inválida') }),
      security: [{ bearerAuth: [] }],
    },
  }, (async (req: any, reply: any) => {
    const tenantId = requireTenantId(req);
    return reply.send(await conversationLogService.transcricao(tenantId, req.params.id));
  }) as any);
}
