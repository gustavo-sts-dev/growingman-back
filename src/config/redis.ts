import { createClient } from 'redis';
import { env } from './env';

// Singleton client instance
let redisClient: ReturnType<typeof createClient> | undefined;

// Initialize client if URL is present
if (env.REDIS_URL) {
  redisClient = createClient({
    url: env.REDIS_URL,
    socket: {
      // Reconnection strategy mainly for local dev/persistent servers.
      // Serverless functions might handle this differently, but basic retry is good.
      reconnectStrategy: (retries) => {
        if (retries > 10) return new Error('Max retries reached');
        return Math.min(retries * 50, 1000);
      }
    }
  });

  redisClient.on('error', (err) => console.error('❌ Redis Client Error', err));
  redisClient.on('ready', () => console.log('✅ Connected to Redis'));
} else {
  console.warn('⚠️ REDIS_URL not provided. Redis features will be disabled/in-memory.');
}

/**
 * Connects to Redis if configured and not already connected.
 * usage: await connectRedis();
 */
export async function connectRedis() {
  if (redisClient && !redisClient.isOpen) {
    await redisClient.connect();
  }
  return redisClient;
}

export { redisClient };
