import { FastifyReply, FastifyRequest } from 'fastify';
import { mercadoPagoOAuthService } from '../services/mercadopago-oauth.service';
import { prisma } from '../../../shared/plugins/prisma';
import { connectRedis } from '../../../config/redis-client';
import { AppError } from '../../../shared/errors/AppError';
import { requireTenantId } from '../../../shared/utils/require-tenant';
import { encrypt } from '../../../shared/utils/crypto';
import { env } from '../../../config/env';

// O `state` amarra o callback ao tenant que iniciou a conexão. Guardado no Redis
// com TTL curto: é de uso único e o fluxo dura segundos, não horas.
const STATE_KEY_PREFIX = 'mp:oauth:state:';
const STATE_TTL_SECONDS = 10 * 60;

export class MpOAuthController {
  /**
   * Passo 1 — o dono clica em "Conectar Mercado Pago" no dashboard.
   * Devolve a URL de autorização do MP (o front redireciona para lá).
   */
  connect = async (req: FastifyRequest, reply: FastifyReply) => {
    const tenantId = requireTenantId(req);

    const state = mercadoPagoOAuthService.generateState();

    // Sem Redis não há como validar o state no callback — e um OAuth sem proteção
    // de CSRF permitiria plugar a conta MP de um atacante no tenant da vítima.
    const redis = await connectRedis().catch(() => undefined);
    if (!redis) {
      throw new AppError('Serviço indisponível para iniciar a conexão. Tente novamente.', 503);
    }
    await redis.set(`${STATE_KEY_PREFIX}${state}`, tenantId, 'EX', STATE_TTL_SECONDS);

    return reply.send({ authorizationUrl: mercadoPagoOAuthService.buildAuthorizationUrl(state) });
  };

  /**
   * Passo 2 — o MP redireciona o dono de volta para cá com `code` + `state`.
   * Rota PÚBLICA (quem chega é o navegador vindo do MP, sem nosso cookie garantido):
   * a autorização vem do `state`, que só existe se NÓS o criamos no passo 1.
   */
  callback = async (
    req: FastifyRequest<{ Querystring: { code?: string; state?: string; error?: string } }>,
    reply: FastifyReply,
  ) => {
    const { code, state, error } = req.query;

    // O dono clicou em "cancelar" na tela do MP.
    if (error) return reply.redirect(this.dashboardUrl('mp_cancelado'));

    if (!code || !state) return reply.redirect(this.dashboardUrl('mp_erro'));

    const redis = await connectRedis().catch(() => undefined);
    if (!redis) return reply.redirect(this.dashboardUrl('mp_erro'));

    // Consome o state (uso único): resgata o tenant e invalida na sequência.
    const stateKey = `${STATE_KEY_PREFIX}${state}`;
    const tenantId = await redis.get(stateKey);
    await redis.del(stateKey);

    if (!tenantId) return reply.redirect(this.dashboardUrl('mp_erro'));

    try {
      const tokens = await mercadoPagoOAuthService.exchangeCodeForTokens(code);

      // SEC-6-1: tokens cifrados em repouso. O refresh_token é credencial de longa
      // duração — um dump do banco não pode entregá-lo em texto puro.
      await prisma.tenant.update({
        where: { id: tenantId },
        data: {
          mp_access_token: encrypt(tokens.accessToken),
          mp_refresh_token: encrypt(tokens.refreshToken),
          mp_user_id: tokens.mpUserId,
          mp_token_expires_at: tokens.expiresAt,
        },
      });

      return reply.redirect(this.dashboardUrl('mp_conectado'));
    } catch (err) {
      req.log.error({ err, tenantId }, '[MP OAuth] Falha ao trocar code por tokens.');
      return reply.redirect(this.dashboardUrl('mp_erro'));
    }
  };

  /** Desconecta a conta MP da barbearia (pagamento online volta a ficar off). */
  disconnect = async (req: FastifyRequest, reply: FastifyReply) => {
    const tenantId = requireTenantId(req);

    await prisma.tenant.update({
      where: { id: tenantId },
      data: {
        mp_access_token: null,
        mp_refresh_token: null,
        mp_user_id: null,
        mp_token_expires_at: null,
      },
    });

    return reply.send({ connected: false });
  };

  /** O callback é aberto no NAVEGADOR do dono: devolvemos ele ao dashboard. */
  private dashboardUrl(status: string): string {
    const base = env.SITE_URL || 'http://localhost:3000';
    return `${base}/dashboard/configuracoes?status=${status}`;
  }
}

export const mpOAuthController = new MpOAuthController();
