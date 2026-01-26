import Redis from 'ioredis';
import { env } from './env';

let redisClient: Redis | undefined;

if (env.REDIS_URL) {
  redisClient = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: null,
    retryStrategy(times) {
      if (times > 3) {
        console.error('❌ Redis: Limite de retentativas atingido. Desistindo...');
        return null;
      }
      return times * 200;
    },
    reconnectOnError: (err) => {
      const targetError = 'READONLY';
      if (err.message.includes(targetError)) return true;
      return false;
    }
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
