import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fastifyPlugin from "fastify-plugin";
import { tenantStorage } from "./prisma";
import { resolveOptionalTenantId } from "../utils/resolve-tenant";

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
  //
  // Antes, só rota autenticada entrava com contexto: na rota PÚBLICA o Prisma
  // rodava sem filtro nenhum, e um `where` esquecido devolvia dado de todos os
  // tenants em silêncio — falha ABERTA. Agora a rota pública também entra
  // escopada, com o mesmo tenant que os controllers já resolviam por conta
  // própria (query, body ou cookie de sessão verificado).
  //
  // A precedência é a de `resolveOptionalTenantId`: sessão autenticada primeiro.
  // O `tenantId` do cliente só é usado quando NÃO há sessão — ele restringe a
  // consulta, nunca amplia, e é o mesmo valor que a página pública já mandava.
  //
  // Sem contexto e sem `tenant_id` explícito, o client estendido agora RECUSA a
  // query (TenantScopeError). Quem é global de propósito — login, webhook de
  // pagamento, cron, script — usa `prismaBase`, que não passa pela extensão.
  app.addHook('preHandler', (request, _reply, done) => {
    const query = request.query as { tenantId?: unknown } | undefined;
    const corpo = request.body as { tenantId?: unknown } | undefined;
    const explicito =
      typeof query?.tenantId === 'string'
        ? query.tenantId
        : typeof corpo?.tenantId === 'string'
          ? corpo.tenantId
          : undefined;

    const tenantId = resolveOptionalTenantId(request, explicito);

    if (tenantId) {
      tenantStorage.run({ tenantId }, () => {
        done();
      });
    } else {
      done();
    }
  });
});
