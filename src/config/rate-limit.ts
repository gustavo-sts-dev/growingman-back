import type { FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';

import { redisClient, connectRedis } from './redis';

/**
 * Configuração de rate limiting
 * 
 * Configuração global: 100 requisições por minuto
 * Definições específicas são configuradas individualmente em cada rota.
 */
export async function setupRateLimit(app: FastifyInstance) {
  // Conectar ao Redis se disponível
  if (redisClient) {
    try {
      await connectRedis();
    } catch (err) {
      console.error('Failed to connect to Redis for rate limiting:', err);
    }
  }

  // Rate limit global (aplicado a todas as rotas, pode ser sobrescrito por rota)
  await app.register(rateLimit, {
    global: true,
    max: 100, // 100 requisições
    timeWindow: '1 minute', // por minuto
    // @ts-ignore - Tipo do redis pode divergir ligeiramente entre as versões, mas é compatível
    redis: redisClient,
    errorResponseBuilder: () => ({
      statusCode: 429,
      error: 'Too Many Requests',
      message: 'Você excedeu o limite de requisições. Tente novamente em alguns instantes.'
    })
  });
}
