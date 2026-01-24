import type { FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import fp from "fastify-plugin";
import { redisClient, connectRedis } from "./redis-client";
import { env } from "./env";

export const setupRateLimit = fp(async (app: FastifyInstance) => {
  if (env.REDIS_URL) {
    try {
      await connectRedis();
    } catch (err) {
      console.error("❌ Failed to connect to Redis for rate limiting:", err);
    }
  }

  await app.register(rateLimit, {
    global: true,
    max: 100,
    timeWindow: "1 minute",
    redis: redisClient?.status === "ready" ? redisClient : null,
    keyGenerator: (request) => request.ip,
    errorResponseBuilder: () => ({
      statusCode: 429,
      error: "Too Many Requests",
      message:
        "Você excedeu o limite de requisições. Tente novamente em alguns instantes.",
    }),
  });
});
