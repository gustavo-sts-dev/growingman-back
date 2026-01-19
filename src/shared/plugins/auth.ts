import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyPlugin from 'fastify-plugin';

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

import { BlacklistedToken } from '../../modules/auth/models/token.model';

export const authPlugin = fastifyPlugin(async (app: FastifyInstance) => {
  app.decorate('authenticate', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const token = request.cookies.accessToken;

      if (!token) {
        throw new Error('Missing access token');
      }

      const decoded = await app.jwt.verify(token);
      request.user = decoded;

      // Check Blacklist
      const isBlacklisted = await BlacklistedToken.findOne({ token });
      if (isBlacklisted) {
        throw new Error('Token is blacklisted');
      }

    } catch (err) {
      reply.status(401).send({
        message: err instanceof Error ? err.message : 'Unauthorized',
        code: 'UNAUTHORIZED'
      });
    }
  });
});
