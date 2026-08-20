import { randomBytes } from 'node:crypto';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const sourcePath = resolve(process.argv[2] || '.env');
const targetPath = resolve(process.argv[3] || '.env.production');

function parseEnv(source) {
  const values = new Map();

  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;

    let value = match[2];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values.set(match[1], value);
  }

  return values;
}

function required(values, key) {
  const value = values.get(key)?.trim();
  if (!value) throw new Error(`Variável obrigatória ausente: ${key}`);
  return value;
}

function quote(value) {
  if (/\r|\n/.test(value)) throw new Error('Valores multilinha não são suportados');
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

const values = parseEnv(await readFile(sourcePath, 'utf8'));
const databaseUrl = new URL(required(values, 'DATABASE_URL'));

if (!databaseUrl.protocol.startsWith('postgres')) {
  throw new Error('DATABASE_URL não aponta para PostgreSQL');
}

const postgresUser = decodeURIComponent(databaseUrl.username);
const postgresPassword = decodeURIComponent(databaseUrl.password);
const postgresDb = databaseUrl.pathname.replace(/^\//, '');

if (!postgresUser || !postgresPassword || !postgresDb) {
  throw new Error('DATABASE_URL precisa conter usuário, senha e banco');
}

databaseUrl.hostname = 'postgres';
databaseUrl.port = '5432';
databaseUrl.searchParams.set('schema', 'public');
databaseUrl.searchParams.delete('sslmode');

const productionValues = new Map(values);
const overrides = {
  NODE_ENV: 'production',
  // Este script copia o `.env` local inteiro. Sem forçar aqui, um
  // BILLING_ENABLED=false de desenvolvimento viajaria para a produção — e o
  // boot seria recusado pela validação em config/env.ts.
  BILLING_ENABLED: 'true',
  PORT: '3333',
  LOG_LEVEL: 'info',
  BACKEND_DOMAIN: 'grow.gustavo-s-sts.com.br',
  FRONT_URL: 'https://growingman.vercel.app',
  SITE_URL: 'https://growingman.vercel.app',
  ALLOWED_ORIGINS: 'https://growingman.vercel.app',
  COOKIE_SECURE: 'true',
  COOKIE_HTTP_ONLY: 'true',
  COOKIE_PATH: '/',
  COOKIE_SAME_SITE: 'none',
  DATABASE_URL: databaseUrl.toString(),
  POSTGRES_USER: postgresUser,
  POSTGRES_PASSWORD: postgresPassword,
  POSTGRES_DB: postgresDb,
  REDIS_PASSWORD: randomBytes(32).toString('hex'),
  S3_ENDPOINT: 'http://minio:9000',
  S3_PRESIGN_ENDPOINT: 'https://grow.gustavo-s-sts.com.br',
  S3_REGION: 'sa-east-1',
  S3_PUBLIC_URL: 'https://grow.gustavo-s-sts.com.br',
  MERCADO_PAGO_REDIRECT_URI: 'https://grow.gustavo-s-sts.com.br/mp-callback',
  RESEND_API_KEY: '',
  RESEND_FROM_EMAIL: '',
  GOOGLE_CLIENT_ID: '',
  GOOGLE_CLIENT_SECRET: '',
  GOOGLE_REDIRECT_URI: '',
  ZAPI_CLIENT_TOKEN: '',
  ZAPI_TOKEN: '',
  ZAPI_INSTANCE_ID: '',
};

for (const [key, value] of Object.entries(overrides)) {
  productionValues.set(key, value);
}

for (const key of [
  'JWT_SECRET',
  'ENCRYPTION_KEY',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY',
  'S3_BUCKET',
  'ASAAS_API_KEY',
  'MERCADO_PAGO_CLIENT_ID',
  'MERCADO_PAGO_CLIENT_SECRET',
]) {
  required(productionValues, key);
}

productionValues.delete('MONGODB_URI');
productionValues.delete('REDIS_URL');

const output = [
  '# Gerado por scripts/prepare-ec2-env.mjs. Não versionar.',
  ...[...productionValues].map(([key, value]) => `${key}=${quote(value)}`),
  '',
].join('\n');

await writeFile(targetPath, output, { encoding: 'utf8', mode: 0o600 });
await chmod(targetPath, 0o600);
console.log(`Arquivo de produção criado: ${targetPath}`);
