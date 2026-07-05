import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fastifyPlugin from "fastify-plugin";
import { tenantStorage } from "./prisma";

declare module "fastify" {
  interface FastifyInstance {
    authenticate: (
      request: FastifyRequest,
      reply: FastifyReply,
    ) => Promise<void>;
  }
}

export const authPlugin = fastifyPlugin(async (app: FastifyInstance) => {
  app.decorate(
    "authenticate",
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        // Aceita token via Cookie ou Header Authorization
        const authHeader = request.headers.authorization;
        const cookieToken = request.cookies?.accessToken;

        let token = cookieToken;
        if (authHeader && authHeader.startsWith('Bearer ')) {
          token = authHeader.split(' ')[1];
        }

        if (!token) {
          return reply.status(401).send({
            message: "Authentication required",
            code: "UNAUTHORIZED",
          });
        }

        const decoded = (await app.jwt.verify(token)) as {
          sub: string;
          tenantId: string;
          role: string;
          type?: string;
        };

        // SEC: Rejeitar refresh tokens usados como access tokens.
        // O refresh token contém `type: "refresh"` e não deve ser aceito
        // como credencial de autenticação (tem payload mínimo e TTL longo).
        if (decoded.type === 'refresh') {
          return reply.status(401).send({
            message: "Invalid token type",
            code: "UNAUTHORIZED",
          });
        }

        if (!decoded || !decoded.tenantId) {
          return reply.status(401).send({
            message: "Invalid token structure: missing tenantId",
            code: "UNAUTHORIZED",
          });
        }

        request.user = decoded;

      } catch (err) {
        return reply.status(401).send({
          message: "Invalid or expired token",
          code: "UNAUTHORIZED",
        });
      }
    },
  );

  // Injeta o tenantId no AsyncLocalStorage para o Prisma (isolamento multi-tenant).
  // Se a rota for pública ou falhar no authenticate, request.user é undefined
  // e o Prisma continuará funcionando sem filtro automático de tenant.
  app.addHook('preHandler', (request, _reply, done) => {
    const tenantId = request.user?.tenantId;

    if (tenantId) {
      tenantStorage.run({ tenantId }, () => {
        done();
      });
    } else {
      done();
    }
  });
});
