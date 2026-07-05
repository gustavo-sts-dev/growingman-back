import { FastifyInstance } from 'fastify';
import { paymentController } from './controllers/payment.controller';

export async function paymentRoutes(app: FastifyInstance) {
  // O endpoint de Webhook deve ser POST. No Asaas configuramos a URL para apontar para /api/webhooks/asaas
  app.post('/asaas', {
    schema: {
      tags: ['Webhooks'],
      summary: 'Asaas Webhook receiver',
      hide: true // Oculta no Swagger
    }
  }, paymentController.webhookAsaas);

  // Webhook do Mercado Pago (pagamento PIX do cliente). URL: /api/webhooks/mercadopago
  app.post('/mercadopago', {
    schema: {
      tags: ['Webhooks'],
      summary: 'Mercado Pago Webhook receiver',
      hide: true // Oculta no Swagger
    }
  }, paymentController.webhookMercadoPago);
}
