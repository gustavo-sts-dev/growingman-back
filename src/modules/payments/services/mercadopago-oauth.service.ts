import { randomBytes } from 'node:crypto';
import { env } from '../../../config/env';
import { AppError } from '../../../shared/errors/AppError';

const MP_HTTP_TIMEOUT_MS = 10_000;
// Domínio BR: o .com genérico rejeitava a aplicação ("não está pronto para se
// conectar"). O tenant é uma barbearia brasileira e a conta MP é do site BR.
const MP_AUTH_URL = 'https://auth.mercadopago.com.br/authorization';

/**
 * OAuth do Mercado Pago: o dono da barbearia CONECTA a conta dele, em vez de
 * caçar um access_token no painel e colar na mão (inviável para o usuário final).
 *
 * O token recebido é o do TENANT — os pagamentos do corte são criados com ele, e
 * o dinheiro cai na conta da barbearia. A conta master (Asaas) segue só para a
 * assinatura do SaaS.
 *
 * ATENÇÃO — o access_token EXPIRA (~180 dias). Guardamos o refresh_token e a data
 * de expiração para renovar sozinhos; sem isso a barbearia pararia de receber PIX
 * do nada, meses depois, sem ninguém entender por quê.
 *
 * TODO(SEC-6-1): access_token e refresh_token são SEGREDOS e hoje ficam em
 * plaintext no banco (VarChar). O refresh_token é credencial de LONGA duração —
 * quem o roubar acessa a conta MP do dono indefinidamente. Cifrar em repouso.
 */

export interface MpOAuthTokens {
  accessToken: string;
  refreshToken: string;
  /** user_id da conta MP conectada (dono da barbearia). */
  mpUserId: string;
  /** Instante em que o access_token expira. */
  expiresAt: Date;
}

interface MpTokenResponse {
  access_token?: string;
  refresh_token?: string;
  user_id?: number | string;
  expires_in?: number;
  message?: string;
  error?: string;
}

export class MercadoPagoOAuthService {
  private requireCredentials(): { clientId: string; clientSecret: string; redirectUri: string } {
    const clientId = env.MERCADO_PAGO_CLIENT_ID;
    const clientSecret = env.MERCADO_PAGO_CLIENT_SECRET;
    const redirectUri = env.MERCADO_PAGO_REDIRECT_URI;

    // Falha explícita: sem isso o erro só apareceria como um 400 opaco do MP.
    if (!clientId || !clientSecret || !redirectUri) {
      throw new AppError(
        'Mercado Pago OAuth não configurado (defina MERCADO_PAGO_CLIENT_ID, _CLIENT_SECRET e _REDIRECT_URI).',
        500,
      );
    }
    return { clientId, clientSecret, redirectUri };
  }

  /** Valor anti-CSRF do fluxo OAuth: amarra o callback a quem iniciou. */
  generateState(): string {
    return randomBytes(32).toString('hex');
  }

  /** URL para a qual o dono é redirecionado para autorizar a conexão. */
  buildAuthorizationUrl(state: string): string {
    const { clientId, redirectUri } = this.requireCredentials();

    const params = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      platform_id: 'mp',
      redirect_uri: redirectUri,
      state,
    });

    return `${MP_AUTH_URL}?${params.toString()}`;
  }

  /** Troca o `code` do callback pelos tokens da conta do dono. */
  async exchangeCodeForTokens(code: string): Promise<MpOAuthTokens> {
    const { clientId, clientSecret, redirectUri } = this.requireCredentials();

    return this.requestToken({
      grant_type: 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
    });
  }

  /** Renova um access_token expirado (ou perto disso) usando o refresh_token. */
  async refreshAccessToken(refreshToken: string): Promise<MpOAuthTokens> {
    const { clientId, clientSecret } = this.requireCredentials();

    return this.requestToken({
      grant_type: 'refresh_token',
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    });
  }

  private async requestToken(body: Record<string, string>): Promise<MpOAuthTokens> {
    let res: Response;
    try {
      res = await fetch(`${env.MERCADO_PAGO_BASE_URL}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(MP_HTTP_TIMEOUT_MS),
      });
    } catch {
      throw new AppError('Não foi possível contatar o Mercado Pago.', 502);
    }

    const data = (await res.json().catch(() => ({}))) as MpTokenResponse;

    if (!res.ok || !data.access_token || !data.refresh_token) {
      throw new AppError(
        `Falha ao conectar com o Mercado Pago: ${data.message || data.error || res.statusText}`,
        502,
      );
    }

    // expires_in vem em segundos; sem ele, assume 180 dias (padrão do MP).
    const expiresInSec = data.expires_in ?? 180 * 24 * 60 * 60;

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      mpUserId: String(data.user_id ?? ''),
      expiresAt: new Date(Date.now() + expiresInSec * 1000),
    };
  }
}

export const mercadoPagoOAuthService = new MercadoPagoOAuthService();
