import 'dotenv/config';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { attachDatabasePool } from '@vercel/functions';
import { AsyncLocalStorage } from 'async_hooks';
import { env } from '../../config/env';

export const tenantStorage = new AsyncLocalStorage<{ tenantId: string }>();

const isVercel = Boolean(process.env.VERCEL);
const pool = new Pool({
  connectionString: env.DATABASE_URL_POOLED ?? env.DATABASE_URL,
  max: isVercel ? 5 : 10,
  idleTimeoutMillis: isVercel ? 20_000 : 30_000,
  connectionTimeoutMillis: 10_000,
});

// Garante drenagem de conexões ociosas antes do congelamento da instância na Vercel.
if (isVercel) {
  attachDatabasePool(pool);
}

const adapter = new PrismaPg(pool);

/**
 * Erro de programação: uma query tocou um modelo com `tenant_id` sem dizer de
 * qual tenant. Não é erro do usuário — vaza dado de todo mundo se passar.
 */
export class TenantScopeError extends Error {
  constructor(model: string, operation: string, detalhe: string) {
    super(`[tenant-scope] ${model}.${operation}: ${detalhe}`);
    this.name = 'TenantScopeError';
  }
}

/**
 * Modelos com `tenant_id`, derivados do schema em runtime (DMMF).
 *
 * Era uma lista manual de exceções (`MODELS_WITHOUT_TENANT_ID`), que estava
 * errada nos dois sentidos: incluía `user` — que TEM tenant_id, e portanto
 * nunca era escopado — e não incluía `Referral`, que NÃO tem o campo e recebia
 * um filtro inválido. Derivar do schema faz modelo novo nascer protegido.
 */
const TENANT_SCOPED_MODELS = new Set(
  Prisma.dmmf.datamodel.models
    .filter((m) => m.fields.some((f) => f.name === 'tenant_id'))
    .map((m) => m.name.toLowerCase()),
);

const CREATE_OPS = new Set(['create', 'createMany', 'createManyAndReturn']);

/** `undefined`/`null` não contam como escopo; qualquer outro valor sim (inclusive `{ in: [...] }`). */
const temEscopo = (v: unknown) => v !== undefined && v !== null;

/**
 * Regra de leitura/alteração: ou existe tenant no contexto (requisição
 * autenticada), ou o chamador passou `tenant_id` explicitamente (rota pública,
 * que resolve o tenant por slug). Sem nenhum dos dois é bug — estoura.
 */
function escoparWhere(where: any, ctx: string | undefined, model: string, operation: string) {
  if (ctx) return { ...where, tenant_id: ctx };
  if (temEscopo(where?.tenant_id)) return where;
  throw new TenantScopeError(
    model,
    operation,
    'sem tenant no contexto e sem `tenant_id` no where. Passe o tenant_id ou use `prismaBase` se a query é global de propósito.',
  );
}

/** Mesma regra para escrita, olhando o payload em vez do where. */
function escoparData(data: any, ctx: string | undefined, model: string, operation: string) {
  if (!data || typeof data !== 'object') {
    throw new TenantScopeError(model, operation, 'payload de escrita ausente ou inválido.');
  }
  const proprio = data.tenant_id;

  if (ctx) {
    if (!temEscopo(proprio)) return { ...data, tenant_id: ctx };
    if (proprio !== ctx) {
      throw new TenantScopeError(
        model,
        operation,
        `tentativa de gravar no tenant ${proprio} durante requisição do tenant ${ctx}.`,
      );
    }
    return data;
  }

  if (temEscopo(proprio)) return data;
  throw new TenantScopeError(
    model,
    operation,
    'sem tenant no contexto e sem `tenant_id` no data. Passe o tenant_id ou use `prismaBase` se a escrita é global de propósito.',
  );
}

export const prismaBase = new PrismaClient({ adapter, log: ['warn', 'error'] });

export const prisma = prismaBase.$extends({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        const modelLower = model?.toLowerCase() ?? '';
        if (!TENANT_SCOPED_MODELS.has(modelLower)) return query(args);

        const ctx = tenantStorage.getStore()?.tenantId;
        const nome = model ?? modelLower;
        const a = args as any;

        if (CREATE_OPS.has(operation)) {
          const data = Array.isArray(a.data)
            ? a.data.map((d: any) => escoparData(d, ctx, nome, operation))
            : escoparData(a.data, ctx, nome, operation);
          return query({ ...a, data });
        }

        if (operation === 'upsert') {
          return query({
            ...a,
            where: escoparWhere(a.where, ctx, nome, operation),
            create: escoparData(a.create, ctx, nome, operation),
          });
        }

        return query({ ...a, where: escoparWhere(a.where, ctx, nome, operation) });
      },
    },
  },
});

/** Tipo inferido do Prisma Client estendido (para evitar `as any` nos consumers). */
export type ExtendedPrismaClient = typeof prisma;
