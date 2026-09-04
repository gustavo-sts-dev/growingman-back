import { FastifyInstance } from 'fastify';
import { whatsappController } from './controllers/whatsapp.controller';
import { conectarSchema } from './schemas/whatsapp.schema';

/**
 * WhatsApp PRÓPRIO da barbearia. Montado em /api/whatsapp.
 *
 * Só TENANT_ADMIN: parear um número é ligar o WhatsApp do negócio ao sistema, e
 * desconectar tira a identidade das mensagens de agendamento. Recepcionista
 * opera a agenda, não o que está plugado nela — mesmo critério do OAuth do
 * Mercado Pago, que também conecta credencial de terceiro por tenant.
 *
 * Nada aqui aceita id de barbearia: o tenant vem sempre do token.
 */
export async function whatsappRoutes(app: FastifyInstance) {
  app.get('/status', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    config: {
      // O painel consulta em laço enquanto o QR está na tela, esperando o
      // pareamento — por isso o teto é mais alto que o de conectar.
      rateLimit: { max: 120, timeWindow: '1 minute' },
    },
    schema: {
      tags: ['WhatsApp'],
      summary: 'Estado da conexão de WhatsApp da barbearia',
      security: [{ bearerAuth: [] }],
    },
  }, whatsappController.status as any);

  app.post('/connect', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    config: {
      // Baixo de propósito: cada chamada pode CRIAR instância no servidor uazapi
      // e queimar vaga do plano. O caminho normal é uma vez, não em laço.
      rateLimit: { max: 10, timeWindow: '1 minute' },
    },
    schema: {
      tags: ['WhatsApp'],
      summary: 'Cria/retoma a instância e devolve QR ou código de pareamento',
      body: conectarSchema,
      security: [{ bearerAuth: [] }],
    },
  }, whatsappController.conectar as any);

  app.delete('/', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    config: {
      rateLimit: { max: 10, timeWindow: '1 minute' },
    },
    schema: {
      tags: ['WhatsApp'],
      summary: 'Desconecta o número próprio (agendamentos voltam ao número do sistema)',
      security: [{ bearerAuth: [] }],
    },
  }, whatsappController.desconectar as any);
}
