import 'dotenv/config';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { AsyncLocalStorage } from 'async_hooks';
import { env } from '../../config/env';

export const tenantStorage = new AsyncLocalStorage<{ tenantId: string }>();

const pool = new Pool({ connectionString: env.DATABASE_URL });
const adapter = new PrismaPg(pool);

// Modelos que NÃO devem ter tenant_id injetado automaticamente
// (são o próprio root ou não possuem o campo)
const MODELS_WITHOUT_TENANT_ID = new Set(['tenant', 'user']);

export const prismaBase = new PrismaClient({ adapter, log: ['warn', 'error'] });

export const prisma = prismaBase.$extends({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        const store = tenantStorage.getStore();
        const modelLower = model?.toLowerCase() ?? '';

        if (store?.tenantId && !MODELS_WITHOUT_TENANT_ID.has(modelLower)) {
          if (operation !== 'create' && operation !== 'createMany') {
            (args as any).where = { ...(args as any).where, tenant_id: store.tenantId };
          }
          // create/createMany: tenant_id é passado explicitamente pelo service.
        }
        return query(args);
      },
    },
  },
});

/** Tipo inferido do Prisma Client estendido (para evitar `as any` nos consumers). */
export type ExtendedPrismaClient = typeof prisma;
