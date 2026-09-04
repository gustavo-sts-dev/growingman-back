import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { zapiWebhookController } from './zapi-webhook.controller';
import { uazapiWebhookController } from './uazapi-webhook.controller';

export async function zapiWebhookRoutes(app: FastifyInstance) {
  /**
   * Receptor único dos webhooks da Z-API. URL a cadastrar no painel:
   *   https://<api>/api/webhooks/zapi/<ZAPI_WEBHOOK_SECRET>
   *
   * O mesmo endereço serve aos três eventos (status de mensagem, conexão e
   * desconexão) — a Z-API discrimina pelo campo `type` do corpo.
   *
   * SEC: rota pública sem autenticação possível (a Z-API não assina nem manda
   * header), então o limite de requisições é a segunda linha de defesa depois
   * do segredo no caminho. 120/min cobre um pico de status de entrega com folga
   * e ainda impede que alguém use o endpoint para varrer segredos à vontade.
   */
  app.post('/zapi/:secret', {
    config: {
      rateLimit: { max: 120, timeWindow: '1 minute' },
    },
    schema: {
      tags: ['Webhooks'],
      summary: 'Z-API (WhatsApp) webhook receiver',
      params: z.object({ secret: z.string().min(1).max(200) }),
      hide: true, // Oculta no Swagger: a URL É o segredo.
    },
  }, zapiWebhookController.receive as any);

  /**
   * Receptor dos webhooks da uazapi — o provedor de RESERVA. URL a cadastrar no
   * painel:
   *   https://<api>/api/webhooks/uazapi/<segredo do servidor>
   *
   * Cada servidor uazapi tem o próprio segredo: UAZAPI_WEBHOOK_SECRET para o do
   * número do sistema, UAZAPI_TENANT_WEBHOOK_SECRET para o das barbearias. Os
   * dois caem nesta mesma rota, e o receptor aceita qualquer um dos dois.
   *
   * Cadastrar com `addUrlEvents: false`: com ele ligado a uazapi anexa
   * `/<evento>` à URL e a requisição não bate nesta rota. O corpo já traz
   * `EventType`, que é como o controller discrimina.
   *
   * SEC: mesmo raciocínio da rota da Z-API — pública por necessidade, com o
   * segredo no caminho e o rate limit como segunda linha de defesa.
   */
  app.post('/uazapi/:secret', {
    config: {
      rateLimit: { max: 120, timeWindow: '1 minute' },
    },
    schema: {
      tags: ['Webhooks'],
      summary: 'uazapi (WhatsApp) webhook receiver',
      params: z.object({ secret: z.string().min(1).max(200) }),
      hide: true, // Oculta no Swagger: a URL É o segredo.
    },
  }, uazapiWebhookController.receive as any);
}
