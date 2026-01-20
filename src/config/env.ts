import z from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().default(3333),
  MONGODB_URI: z.url(),
  JWT_SECRET: z.string().min(1),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  ALLOWED_ORIGINS: z.string().default('http://localhost:5173'),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  COOKIE_SECURE: z.coerce.boolean().default(false),
  COOKIE_HTTP_ONLY: z.coerce.boolean().default(true),
  COOKIE_PATH: z.string().default('/'),
  REDIS_URL: z.string(), // Optional for dev, required for prod if rate limiting is critical
});

const _env = envSchema.safeParse(process.env);

if (!_env.success) {
  console.error('❌ Invalid environment variables', _env.error.format());
  // throw new Error('Invalid environment variables'); // Don't throw top-level to allow debug handler to catch it later
}

export const env = _env.success ? _env.data : (process.env as any);
