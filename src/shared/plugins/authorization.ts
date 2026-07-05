import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyPlugin from 'fastify-plugin';
import { Role } from '@prisma/client';

declare module 'fastify' {
  interface FastifyInstance {
    authorize: (roles: Role[]) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

/**
 * Plugin de autorização baseada em roles.
 *
 * Uso nas rotas:
 * ```ts
 * onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'BARBER'])]
 * ```
 *
 * Requer que `authenticate` tenha executado antes (request.user populado).
 * Usa o enum `Role` do Prisma para type-safety — roles inválidos são
 * detectados em compile-time.
 */
export const authorizationPlugin = fastifyPlugin(async (app: FastifyInstance) => {
  app.decorate('authorize', (allowedRoles: Role[]) => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) {
        return reply.status(401).send({
          message: 'Usuário não autenticado',
          code: 'UNAUTHORIZED',
        });
      }

      const userRole = request.user.role as Role;

      if (!allowedRoles.includes(userRole)) {
        return reply.status(403).send({
          message: 'Acesso negado. Você não tem permissão para acessar este recurso.',
          code: 'FORBIDDEN',
        });
      }
    };
  });
});
