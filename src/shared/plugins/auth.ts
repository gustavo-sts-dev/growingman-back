import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fastifyPlugin from "fastify-plugin";
import { BlacklistedToken } from "../../modules/auth/models/token.model";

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
        const token = request.cookies.accessToken;

        if (!token) {
          return reply.status(401).send({
            message: "Authentication required",
            code: "UNAUTHORIZED",
          });
        }

        // CORREÇÃO: Fazemos o cast para o tipo payload definido na interface do plugin
        const decoded = (await app.jwt.verify(token)) as any;

        // Validação manual de segurança para garantir que o payload tem a estrutura certa
        if (!decoded || decoded.type !== "access") {
          return reply.status(401).send({
            message: "Invalid token type",
            code: "UNAUTHORIZED",
          });
        }

        // PERFORMANCE: .lean() para busca ultra-rápida no MongoDB (retorna objeto puro)
        const isBlacklisted = await BlacklistedToken.findOne({ token }).lean();

        if (isBlacklisted) {
          return reply.status(401).send({
            message: "Session invalidated",
            code: "UNAUTHORIZED",
          });
        }

        // Sucesso: Injetamos o usuário no request
        request.user = decoded;
      } catch (err) {
        return reply.status(401).send({
          message: "Invalid or expired token",
          code: "UNAUTHORIZED",
        });
      }
    },
  );
});
