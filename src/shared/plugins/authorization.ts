import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyPlugin from 'fastify-plugin';

declare module 'fastify' {
  interface FastifyInstance {
    authorize: (roles: string[]) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

/**
 * Plugin de autorização baseado em roles (RBAC)
 * 
 * Verifica se o usuário autenticado possui uma das roles permitidas
 * para acessar o recurso.
 * 
 * Uso:
 * app.get('/admin-only', {
 *   onRequest: [app.authenticate, app.authorize(['admin'])]
 * }, handler);
 */
export const authorizationPlugin = fastifyPlugin(async (app: FastifyInstance) => {
  app.decorate('authorize', (allowedRoles: string[]) => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        // Verificar se o usuário está autenticado
        if (!request.user) {
          return reply.status(401).send({
            message: 'Usuário não autenticado',
            code: 'UNAUTHORIZED'
          });
        }

        const userRole = (request.user as any).role;

        // Verificar se o usuário possui uma das roles permitidas
        if (!allowedRoles.includes(userRole)) {
          return reply.status(403).send({
            message: 'Acesso negado. Você não tem permissão para acessar este recurso.',
            code: 'FORBIDDEN',
            requiredRoles: allowedRoles,
            userRole: userRole
          });
        }

        // Usuário autorizado, continuar
      } catch (err) {
        return reply.status(500).send({
          message: 'Erro ao verificar autorização',
          code: 'AUTHORIZATION_ERROR'
        });
      }
    };
  });
});
