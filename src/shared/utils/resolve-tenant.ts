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

  return verifiedSessionPayload(req)?.tenantId;
}

/**
 * Payload do JWT da sessão, ou `null` quando não há sessão válida.
 *
 * Serve para rotas PÚBLICAS distinguirem "veio da página pública, sem login" de
 * "veio do painel, com sessão" — elas não têm `app.authenticate`, então
 * `req.user` está sempre vazio e não serve como sinal.
 *
 * SEC: usa jwt.verify() e não jwt.decode(). O decode não confere assinatura,
 * então aceitaria um token forjado à mão. Falha em silêncio (retorna null) se o
 * token estiver expirado ou inválido: aqui é best-effort para rota pública, não
 * autorização — quem autoriza é o `app.authenticate` das rotas protegidas.
 */
export function verifiedSessionPayload(req: FastifyRequest): any | null {
  const candidatos = [
    req.cookies?.accessToken,
    req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7)
      : undefined,
  ];

  for (const token of candidatos) {
    if (!token) continue;
    try {
      return req.server.jwt.verify(token);
    } catch {
      // Token inválido/expirado: tenta o próximo candidato.
    }
  }

  return null;
}
