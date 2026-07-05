import { FastifyRequest } from 'fastify';
import { AppError } from '../errors/AppError';

/**
 * Extrai e valida o `tenantId` do token JWT de um request autenticado.
 *
 * Uso: em qualquer handler que exige `onRequest: [app.authenticate]` e precisa
 * do tenantId do usuário logado. Lança 401 se o token não contém tenantId
 * (nunca deveria acontecer se authenticate passou, mas garante a invariante).
 *
 * Substitui o padrão repetido `(req.user as any)?.tenantId` por uma chamada
 * tipada e segura com mensagem de erro consistente.
 */
export function requireTenantId(req: FastifyRequest): string {
  const tenantId = req.user?.tenantId;
  if (!tenantId) {
    throw new AppError('Acesso não autorizado', 401, 'UNAUTHORIZED');
  }
  return tenantId;
}

/**
 * Extrai o userId do token JWT de um request autenticado.
 */
export function requireUserId(req: FastifyRequest): string {
  const userId = req.user?.sub;
  if (!userId) {
    throw new AppError('Acesso não autorizado', 401, 'UNAUTHORIZED');
  }
  return userId;
}
