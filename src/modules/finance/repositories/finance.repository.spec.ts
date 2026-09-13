import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../shared/plugins/prisma';
import { PrismaFinanceRepository } from './finance.repository';

/**
 * Regressão: "Unknown argument `tenant_id`" ao lançar despesa, receita, vale ou
 * pagamento de comissão.
 *
 * A extensão de isolamento injeta `tenant_id` em todo create que não o traga. O
 * repositório montava o lançamento na forma de RELAÇÃO (`tenant: { connect }`),
 * e o Prisma recusa as duas formas no mesmo payload. Estes testes travam a forma
 * escalar: nenhuma chave de relação no payload, e os ids como colunas.
 */
vi.mock('../../../shared/plugins/prisma', () => {
  const prismaMock: any = {
    transaction: { create: vi.fn() },
    commissionLedger: { updateMany: vi.fn() },
    $transaction: vi.fn((cb: any) => cb(prismaMock)),
  };
  return { prisma: prismaMock };
});

const mockedPrisma = vi.mocked(prisma, true);

const TENANT_ID = '9dcbbb5c-cc1a-416f-8d0c-a7427762a37a';
const RELACOES = ['tenant', 'cash_register', 'barber_profile', 'booking'];

const base = {
  tenantId: TENANT_ID,
  type: 'EXPENSE',
  amount: new Prisma.Decimal(25),
  paymentMethod: 'CASH',
  description: '',
};

const payloadDoCreate = () => (mockedPrisma.transaction.create.mock.calls[0][0] as any).data;

describe('PrismaFinanceRepository — payload do lançamento', () => {
  let repo: PrismaFinanceRepository;

  beforeEach(() => {
    vi.clearAllMocks();
    repo = new PrismaFinanceRepository();
  });

  it('grava na forma escalar, sem nenhuma chave de relação (o caso que quebrou)', async () => {
    await repo.createTransaction({ ...base, cashRegisterId: 'register-1' });

    const data = payloadDoCreate();
    expect(data.tenant_id).toBe(TENANT_ID);
    expect(data.cash_register_id).toBe('register-1');
    for (const relacao of RELACOES) expect(data).not.toHaveProperty(relacao);
  });

  it('sem caixa nem barbeiro, grava as colunas como null em vez de omitir o vínculo', async () => {
    await repo.createTransaction({ ...base, paymentMethod: 'PIX' });

    const data = payloadDoCreate();
    expect(data.cash_register_id).toBeNull();
    expect(data.barber_profile_id).toBeNull();
  });

  it('pagamento de comissão usa o mesmo payload e ainda baixa o ledger do barbeiro', async () => {
    await repo.createCommissionPayment({
      ...base,
      type: 'COMMISSION_PAYMENT',
      barberProfileId: 'barber-1',
      cashRegisterId: 'register-1',
    });

    const data = payloadDoCreate();
    expect(data.tenant_id).toBe(TENANT_ID);
    expect(data.barber_profile_id).toBe('barber-1');
    for (const relacao of RELACOES) expect(data).not.toHaveProperty(relacao);

    expect(mockedPrisma.commissionLedger.updateMany).toHaveBeenCalledWith({
      where: { tenant_id: TENANT_ID, barber_profile_id: 'barber-1', status: 'UNPAID' },
      data: { status: 'PAID_OUT_MANUAL' },
    });
  });
});
