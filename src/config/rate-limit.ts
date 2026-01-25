import type { FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import fp from "fastify-plugin";
import { redisClient, connectRedis } from "./redis-client";
import { env } from "./env";

export const setupRateLimit = fp(async (app: FastifyInstance) => {
  let redisForRateLimit = null;

  if (env.REDIS_URL) {
    try {
      // Tenta conectar com um timeout curto (ex: 2 segundos)
      // Se demorar mais que isso, assumimos falha e usamos memória para não travar o boot
      await Promise.race([
        connectRedis(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Redis connection timeout")), 2000)
        )
      ]);

      if (redisClient?.status === "ready") {
        redisForRateLimit = redisClient;
      }
    } catch (err) {
      console.warn("⚠️ Redis connection failed or timed out. Falling back to in-memory rate limiting.", err);
      // Não damos throw aqui para não derrubar o servidor
    }
  }

  await app.register(rateLimit, {
    global: true,
    max: 100,
    timeWindow: "1 minute",
    redis: redisForRateLimit,
    keyGenerator: (request) => request.ip,
    errorResponseBuilder: () => ({
      statusCode: 429,
      error: "Too Many Requests",
      message:
        "Você excedeu o limite de requisições. Tente novamente em alguns instantes.",
    }),
  });
});
