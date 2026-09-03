import { FastifyInstance } from 'fastify';
import { Role } from '@prisma/client';
import { pushController } from './push.controller';
import { subscribeSchema, unsubscribeSchema } from './push.schema';

// Papéis que operam o painel e, portanto, podem receber push de agendamento.
// CLIENT nunca assina: o cliente é notificado por WhatsApp, não aqui.
const MANAGEMENT_ROLES: Role[] = ['TENANT_ADMIN', 'RECEPTIONIST', 'BARBER'];

export async function pushRoutes(app: FastifyInstance) {
  app.post('/subscribe', {
    onRequest: [app.authenticate, app.authorize(MANAGEMENT_ROLES)],
    schema: {
      tags: ['Push'],
      summary: 'Registra a inscrição Web Push do navegador atual',
      body: subscribeSchema,
    },
  }, pushController.subscribe as any);

  // Sem `authorize`: desativar a própria inscrição é sempre permitido a quem
  // está logado — inclusive se o papel mudou desde que assinou.
  app.delete('/subscribe', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Push'],
      summary: 'Remove a inscrição Web Push do navegador atual',
      body: unsubscribeSchema,
    },
  }, pushController.unsubscribe as any);
}
