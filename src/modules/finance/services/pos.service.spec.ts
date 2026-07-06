import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PosService } from './pos.service';
import { prisma, tenantStorage } from '../../../shared/plugins/prisma';
import { financeService } from './finance.service';
import { AppError } from '../../../shared/errors/AppError';

vi.mock('../../../shared/plugins/prisma', () => {
  const prismaMock: any = {
    catalogItem: {
      findMany: vi.fn(),
      update: vi.fn(),
    },
    transaction: {
      create: vi.fn(),
    },
    $transaction: vi.fn((cb: any) => cb(prismaMock)),
  };
  return { prisma: prismaMock, tenantStorage: { getStore: vi.fn() } };
});

vi.mock('./finance.service', () => ({
  financeService: { getCurrentCashRegister: vi.fn() },
}));

const mockedPrisma = vi.mocked(prisma, true);
const mockedTenantStorage = vi.mocked(tenantStorage, true);
const mockedFinance = vi.mocked(financeService, true);

const TENANT_ID = 'tenant-1';

describe('PosService.processSale — tenant ownership & batch', () => {
  let service: PosService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new PosService();
    mockedTenantStorage.getStore.mockReturnValue({ tenantId: TENANT_ID });
    mockedFinance.getCurrentCashRegister.mockResolvedValue({ id: 'register-1' } as any);
  });

  it('busca os produtos em UMA query com filtro de tenant + type (sem N+1)', async () => {
    mockedPrisma.catalogItem.findMany.mockResolvedValue([
      { id: 'prod-1', name: 'Pomada', type: 'PRODUCT', base_price: 30, stock_quantity: 10 },
      { id: 'prod-2', name: 'Óleo', type: 'PRODUCT', base_price: 20, stock_quantity: 5 },
    ] as any);

    await service.processSale(
      [
        { catalog_item_id: 'prod-1', quantity: 2 },
        { catalog_item_id: 'prod-2', quantity: 1 },
      ],
      'CASH',
    );

    // Uma única leitura, escopada ao tenant e a produtos.
    expect(mockedPrisma.catalogItem.findMany).toHaveBeenCalledTimes(1);
    const arg = mockedPrisma.catalogItem.findMany.mock.calls[0]![0] as any;
    expect(arg.where).toMatchObject({ tenant_id: TENANT_ID, type: 'PRODUCT' });
    expect(arg.where.id).toEqual({ in: ['prod-1', 'prod-2'] });

    // Total = 30*2 + 20*1 = 80.
    const txArg = mockedPrisma.transaction.create.mock.calls[0]![0] as any;
    expect(txArg.data.amount).toBe(80);
  });

  it('REJEITA quando um item não pertence ao tenant (não veio no findMany escopado)', async () => {
    // O produto de outro tenant simplesmente não retorna na query escopada.
    mockedPrisma.catalogItem.findMany.mockResolvedValue([] as any);

    await expect(
      service.processSale([{ catalog_item_id: 'prod-de-outro-tenant', quantity: 1 }], 'CASH'),
    ).rejects.toBeInstanceOf(AppError);

    // Nada é decrementado nem registrado.
    expect(mockedPrisma.catalogItem.update).not.toHaveBeenCalled();
    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
  });

  it('REJEITA quando o estoque é insuficiente, antes de abrir a transação', async () => {
    mockedPrisma.catalogItem.findMany.mockResolvedValue([
      { id: 'prod-1', name: 'Pomada', type: 'PRODUCT', base_price: 30, stock_quantity: 1 },
    ] as any);

    await expect(
      service.processSale([{ catalog_item_id: 'prod-1', quantity: 5 }], 'CASH'),
    ).rejects.toThrow(/Estoque insuficiente/);

    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
  });

  it('exige caixa aberto', async () => {
    mockedFinance.getCurrentCashRegister.mockResolvedValue(null as any);

    await expect(
      service.processSale([{ catalog_item_id: 'prod-1', quantity: 1 }], 'CASH'),
    ).rejects.toThrow(/caixa/i);
  });
});
