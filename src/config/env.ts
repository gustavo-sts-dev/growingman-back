import z from 'zod';
import dotenv from 'dotenv';

dotenv.config();

/**
 * `z.coerce.boolean()` faz `Boolean(valorDaEnv)` — e como env vars do dotenv
 * SEMPRE chegam como string, `Boolean("false")` é `true` (qualquer string não
 * vazia é truthy em JS)! Isso fazia `COOKIE_SECURE=false` no `.env` ser lido
 * como `true`, forçando cookies `Secure` mesmo em HTTP local — o navegador
 * descarta esses cookies silenciosamente e o login "funciona" (200) mas a
 * sessão nunca fica salva. Este helper compara a string real.
 */
const booleanEnv = (defaultValue: boolean) =>
  z.preprocess((val) => {
    if (val === undefined) return defaultValue;
    if (typeof val === 'boolean') return val;
    return String(val).trim().toLowerCase() === 'true';
  }, z.boolean());

const envSchema = z.object({
  PORT: z.coerce.number().default(3333),
  // SEC: JWT_SECRET deve ter pelo menos 32 caracteres para HMAC-SHA256 seguro.
  JWT_SECRET: z.string().min(32, 'JWT_SECRET deve ter pelo menos 32 caracteres'),
  // DATABASE_URL validada aqui (antes era lida diretamente em prisma.ts sem validação).
  DATABASE_URL: z.string().url('DATABASE_URL deve ser uma URL de conexão válida'),
  RESEND_API_KEY: z.string().optional().default('re_123456789'),
  RESEND_FROM_EMAIL: z.string().optional().default('onboarding@resend.dev'),
  // URL base do frontend (Next). Usada para montar links em e-mails, ex.: reset de senha.
  FRONT_URL: z.string().optional().default('http://localhost:3000'),
  ASAAS_API_KEY: z.string().optional().default(''),
  ASAAS_ENVIRONMENT: z.enum(['sandbox', 'production']).default('sandbox'),
  // Mercado Pago (pagamento PIX do cliente). O access_token do PAGAMENTO vem do
  // TENANT (banco), não daqui. Este env é só a base URL da API REST do MP (opcional).
  MERCADO_PAGO_BASE_URL: z.string().optional().default('https://api.mercadopago.com'),
  // Secret para validar a assinatura (x-signature) dos webhooks do MP.
  MERCADO_PAGO_WEBHOOK_SECRET: z.string().optional(),
  // Z-API (WhatsApp)
  ZAPI_INSTANCE_ID: z.string().optional(),
  ZAPI_TOKEN: z.string().optional(),
  ZAPI_CLIENT_TOKEN: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  ALLOWED_ORIGINS: z.string().default('http://localhost:5173'),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  COOKIE_SECURE: booleanEnv(false),
  COOKIE_HTTP_ONLY: booleanEnv(true),
  COOKIE_PATH: z.string().default('/'),
  REDIS_URL: z.string(),
  // ── Storage S3 (MinIO em dev / S3 em prod) ──
  S3_ENDPOINT: z.string().default('http://localhost:9000'),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY: z.string().default('icon_minio'),
  S3_SECRET_KEY: z.string().default('icon_minio_secret'),
  S3_BUCKET: z.string().default('icon-uploads'),
  S3_PUBLIC_URL: z.string().default('http://localhost:9000'),
});

const _env = envSchema.safeParse(process.env);

if (!_env.success) {
  console.error('❌ Invalid environment variables', _env.error.format());
  process.exit(1);
}

export const env = _env.data;
