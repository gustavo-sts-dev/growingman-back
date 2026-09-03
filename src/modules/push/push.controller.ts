import { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { pushService } from './push.service';
import { subscribeSchema, unsubscribeSchema } from './push.schema';

export const pushController = {
  /** Registra a inscrição do navegador atual para o usuário logado. */
  async subscribe(req: FastifyRequest, reply: FastifyReply) {
    const { endpoint, keys } = req.body as z.infer<typeof subscribeSchema>;
    await pushService.saveSubscription({
      tenantId: req.user.tenantId,
      userId: req.user.sub,
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      userAgent: req.headers['user-agent'] ?? null,
    });
    return reply.code(201).send({ ok: true });
  },

  /** Remove a inscrição (o usuário desativou as notificações neste navegador). */
  async unsubscribe(req: FastifyRequest, reply: FastifyReply) {
    const { endpoint } = req.body as z.infer<typeof unsubscribeSchema>;
    await pushService.deleteSubscription(endpoint);
    return reply.code(200).send({ ok: true });
  },
};
