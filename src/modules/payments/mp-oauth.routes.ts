import { FastifyInstance } from 'fastify';
import { mpOAuthController } from './controllers/mp-oauth.controller';

/**
 * OAuth do Mercado Pago — o dono da barbearia conecta a conta dele pelo dashboard,
 * em vez de copiar um access_token na mão. Montado em /api/payments/mp.
 */
export async function mpOAuthRoutes(app: FastifyInstance) {
  // Início do fluxo: só o dono da barbearia conecta a conta que vai receber.
  app.get('/oauth/connect', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Payments'],
      summary: 'Devolve a URL de autorização do Mercado Pago',
      security: [{ bearerAuth: [] }],
    },
  }, mpOAuthController.connect);

  // PÚBLICA de propósito: quem chega aqui é o navegador redirecionado pelo MP, e
  // não há garantia de cookie. A autorização vem do `state` (uso único, criado por
  // nós no /connect) — sem ele, o callback é rejeitado.
  app.get('/oauth/callback', {
    schema: {
      tags: ['Payments'],
      summary: 'Callback do OAuth do Mercado Pago',
      hide: true,
    },
  }, mpOAuthController.callback);

  app.delete('/oauth', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Payments'],
      summary: 'Desconecta a conta Mercado Pago da barbearia',
      security: [{ bearerAuth: [] }],
    },
  }, mpOAuthController.disconnect);
}

/**
 * Mesmo callback, num caminho CURTO (`/mp-callback`, na raiz).
 *
 * O campo de redirect URI do painel do Mercado Pago tem limite de tamanho e
 * truncava a URL longa (`/api/payments/mp/oauth/callback`), fazendo o MP recusar
 * o fluxo com `strictRedirectUriMismatch`. Qual dos dois vale é decidido pelo
 * MERCADO_PAGO_REDIRECT_URI — o handler é o mesmo.
 */
export async function mpOAuthShortCallbackRoute(app: FastifyInstance) {
  app.get('/mp-callback', {
    schema: {
      tags: ['Payments'],
      summary: 'Callback do OAuth do Mercado Pago (caminho curto)',
      hide: true,
    },
  }, mpOAuthController.callback);
}
