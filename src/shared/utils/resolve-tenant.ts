import { FastifyRequest } from 'fastify';

/**
 * Resolve o `tenantId` em rotas PÚBLICAS (sem `onRequest: app.authenticate`)
 * que precisam atender tanto a página pública do tenant (`/{slug}`, sem
 * sessão) quanto o dashboard autenticado (cookie `accessToken`).
 *
 * Ordem de resolução:
 * 1. `req.user.tenantId` — presente se alguma outra camada já autenticou.
 * 2. `explicitTenantId` — enviado explicitamente (query/body) pela página
 *    pública, que não tem sessão.
 * 3. Cookie `accessToken` (sessão do dashboard) — **verifica a assinatura**
 *    do JWT (não apenas decode) para evitar aceitar tokens forjados.
 *    Falha silenciosa: se o token estiver expirado ou inválido, ignora e
 *    tenta os próximos fallbacks.
 * 4. Header `Authorization: Bearer` — mesma lógica verificada.
 *
 * Sem isso, chamadas do dashboard a rotas públicas (ex.: `GET /barbers`,
 * `GET /services`) sempre falhavam com "Tenant ID é obrigatório", pois o
 * cookie nunca era inspecionado (só o header, que o frontend nunca envia).
 */
export function resolveOptionalTenantId(
  req: FastifyRequest,
  explicitTenantId?: string,
): string | undefined {
  const fromUser = req.user?.tenantId;
  if (fromUser) return fromUser;

  if (explicitTenantId) return explicitTenantId;

  // SEC: Usa jwt.verify() em vez de jwt.decode() — decode sem verificar
  // assinatura aceita tokens forjados. O verify valida a assinatura e o TTL.
  // Wrappado em try-catch: se o token estiver expirado/inválido, ignora
  // silenciosamente (é best-effort para rotas públicas, não autorização).
  const cookieToken = req.cookies?.accessToken;
  if (cookieToken) {
    try {
      const decoded: any = req.server.jwt.verify(cookieToken);
      if (decoded?.tenantId) return decoded.tenantId;
    } catch {
      // Cookie inválido/expirado: ignora e tenta os próximos fallbacks.
    }
  }

  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    try {
      const token = authHeader.slice(7);
      const decoded: any = req.server.jwt.verify(token);
      if (decoded?.tenantId) return decoded.tenantId;
    } catch {
      // Header inválido: ignora.
    }
  }

  return undefined;
}
