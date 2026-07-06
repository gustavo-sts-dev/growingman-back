import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BarberService } from './barber.service';
import { prisma } from '../../../shared/plugins/prisma';

// Mock do Prisma estendido usado pelo service.
vi.mock('../../../shared/plugins/prisma', () => {
  const prismaMock: any = {
    user: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    tenant: {
      findUnique: vi.fn(),
    },
    barberProfile: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    bookingItem: {
      count: vi.fn(),
      findMany: vi.fn(),
    },
    commissionLedger: {
      count: vi.fn(),
    },
    $transaction: vi.fn(async (ops: any) => {
      // Aceita tanto array de promises quanto callback.
      if (Array.isArray(ops)) return Promise.all(ops);
      return ops(prismaMock);
    }),
  };
  return { prisma: prismaMock };
});

const mockedPrisma = vi.mocked(prisma, true);

const TENANT_ID = 'tenant-1';

// Resultado que o Prisma devolve QUANDO o service usa `select` (sem password_hash).
const selectedUser = {
  id: 'barber-user-id',
  name: 'Barbeiro Teste',
  email: 'barbeiro@example.com',
  phone: '11999999999',
  barber_profile: {
    is_active: true,
    default_commission_rate: 40,
    asaas_wallet_id: null,
  },
};

describe('BarberService — password_hash nunca vaza', () => {
  let service: BarberService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new BarberService();
    mockedPrisma.tenant.findUnique.mockResolvedValue({ global_commission_rate: 30 } as any);
  });

  it('create() devolve um DTO SEM password_hash e chama o Prisma com `select` (não `include`)', async () => {
    mockedPrisma.user.findFirst.mockResolvedValue(null as any); // e-mail livre
    mockedPrisma.user.create.mockResolvedValue(selectedUser as any);

    const result = await service.create(TENANT_ID, {
      fullName: 'Barbeiro Teste',
      email: 'barbeiro@example.com',
      phone: '11999999999',
      password: 'segredo123',
    } as any);

    // A resposta não pode conter o hash (nem a chave).
    expect(result).not.toHaveProperty('password_hash');
    expect(result).toMatchObject({
      id: 'barber-user-id',
      name: 'Barbeiro Teste',
      email: 'barbeiro@example.com',
      isActive: true,
    });

    // A query de create deve pedir `select` (allowlist), nunca `include` do User inteiro.
    const createArg = mockedPrisma.user.create.mock.calls[0]![0] as any;
    expect(createArg).toHaveProperty('select');
    expect(createArg).not.toHaveProperty('include');
    // E o select NÃO deve pedir password_hash.
    expect(createArg.select).not.toHaveProperty('password_hash');
  });

  it('update() devolve um DTO SEM password_hash', async () => {
    mockedPrisma.user.findFirst.mockResolvedValue({ id: 'barber-user-id', email: 'barbeiro@example.com' } as any);
    mockedPrisma.user.update.mockResolvedValue(selectedUser as any);

    const result = await service.update('barber-user-id', TENANT_ID, {
      fullName: 'Novo Nome',
    } as any);

    expect(result).not.toHaveProperty('password_hash');
    const updateArg = mockedPrisma.user.update.mock.calls[0]![0] as any;
    expect(updateArg).toHaveProperty('select');
    expect(updateArg).not.toHaveProperty('include');
  });

  it('getById() usa `select` e devolve DTO sem password_hash', async () => {
    mockedPrisma.user.findFirst.mockResolvedValue(selectedUser as any);

    const result = await service.getById('barber-user-id', TENANT_ID);

    expect(result).not.toHaveProperty('password_hash');
    const findArg = mockedPrisma.user.findFirst.mock.calls[0]![0] as any;
    expect(findArg).toHaveProperty('select');
    expect(findArg.select).not.toHaveProperty('password_hash');
  });

  it('delete() sem histórico deleta profile+user dentro de uma transação', async () => {
    mockedPrisma.user.findFirst.mockResolvedValue({ id: 'barber-user-id' } as any);
    mockedPrisma.barberProfile.findFirst.mockResolvedValue({ id: 'bp-1' } as any);
    mockedPrisma.bookingItem.count.mockResolvedValue(0 as any);
    mockedPrisma.commissionLedger.count.mockResolvedValue(0 as any);

    const result = await service.delete('barber-user-id', TENANT_ID);

    expect(result).toEqual({ softDeleted: false });
    // Hard-delete deve rodar dentro de $transaction (atomicidade).
    expect(mockedPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('delete() COM histórico faz soft-delete (desativa), sem deletar', async () => {
    mockedPrisma.user.findFirst.mockResolvedValue({ id: 'barber-user-id' } as any);
    mockedPrisma.barberProfile.findFirst.mockResolvedValue({ id: 'bp-1' } as any);
    mockedPrisma.bookingItem.count.mockResolvedValue(3 as any);
    mockedPrisma.commissionLedger.count.mockResolvedValue(0 as any);

    const result = await service.delete('barber-user-id', TENANT_ID);

    expect(result).toEqual({ softDeleted: true });
    expect(mockedPrisma.barberProfile.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { is_active: false } }),
    );
    expect(mockedPrisma.user.delete).not.toHaveBeenCalled();
  });
});
