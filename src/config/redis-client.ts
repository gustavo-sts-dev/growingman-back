import Redis from 'ioredis';
import { env } from './env';


let redisClient: Redis | undefined;


if (env.REDIS_URL) {
  // ioredis constructor automatically handles connection
  redisClient = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: null,
    retryStrategy(times) {
      if (times > 10) return null;
      return Math.min(times * 50, 2000);
    },
  });

  redisClient.on('error', (err) => console.error('❌ Redis Client Error', err));
  redisClient.on('connect', () => console.log('✅ Connected to Redis'));
} else {
  console.warn('⚠️ REDIS_URL not provided. Redis features will be disabled/in-memory.');
}


export async function connectRedis() {
  if (redisClient && redisClient.status !== 'ready' && redisClient.status !== 'connecting') {
    await redisClient.connect();
  }
  return redisClient;
}

export { redisClient };
