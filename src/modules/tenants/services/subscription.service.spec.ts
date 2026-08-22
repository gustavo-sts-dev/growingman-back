import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SubscriptionService, GRACE_DAYS } from './subscription.service';
import { prismaBase } from '../../../shared/plugins/prisma';
import { asaasService } from '../../payments/services/asaas.service';

vi.mock('../../../shared/plugins/prisma', () => ({
  prismaBase: {
    tenant: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    barberProfile: { count: vi.fn() },
  },
}));

vi.mock('../../payments/services/asaas.service', () => ({
  asaasService: {
    createCustomer: vi.fn(),
    createSubscription: vi.fn(),
    updateSubscriptionValue: vi.fn(),
  },
}));

vi.mock('../../../config/env', () => ({
  env: { get BILLING_ENABLED() { return process.env.__BILLING !== 'off'; } },
}));

const prisma = vi.mocked(prismaBase, true);
const asaas = vi.mocked(asaasService, true);

const TENANT_ID = 'tenant-1';
const DAY_MS = 24 * 60 * 60 * 1000;

describe('SubscriptionService', () => {
  let service: SubscriptionService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new SubscriptionService();
    delete process.env.__BILLING;
  });

  describe('createForTenant', () => {
    const params = {
      tenantId: TENANT_ID,
      ownerName: 'Gustavo',
      ownerEmail: 'g@teste.com',
      ownerCpfCnpj: '52998224725',
      firstDueDate: new Date('2026-03-01T12:00:00.000-03:00'),
    };

    it('cria cliente e assinatura, e guarda os dois ids', async () => {
      prisma.tenant.findUnique.mockResolvedValue({
        id: TENANT_ID,
        name: 'Barbearia do Zé',
        asaas_customer_id: null,
        asaas_subscription_id: null,
      } as any);
      prisma.barberProfile.count.mockResolvedValue(2 as any);
      asaas.createCustomer.mockResolvedValue({ id: 'cus_1' } as any);
      asaas.createSubscription.mockResolvedValue({ id: 'sub_1' } as any);

      const r = await service.createForTenant(params);

      expect(r).toEqual({ subscriptionId: 'sub_1' });
      // 110 de base + 15 x 2 profissionais.
      expect(asaas.createSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ customerId: 'cus_1', value: 140 }),
      );
      expect(prisma.tenant.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            asaas_subscription_id: 'sub_1',
            subscription_status: 'ACTIVE',
          }),
        }),
      );
    });

    it('NÃO cria uma segunda assinatura para quem já tem', async () => {
      // Chamar duas vezes significaria cobrar a barbearia em dobro, todo mês.
      prisma.tenant.findUnique.mockResolvedValue({
        id: TENANT_ID,
        name: 'X',
        asaas_customer_id: 'cus_1',
        asaas_subscription_id: 'sub_ja_existe',
      } as any);

      const r = await service.createForTenant(params);

      expect(r).toEqual({ subscriptionId: 'sub_ja_existe' });
      expect(asaas.createSubscription).not.toHaveBeenCalled();
    });

    it('não cobra nada com BILLING_ENABLED desligado', async () => {
      process.env.__BILLING = 'off';

      expect(await service.createForTenant(params)).toBeNull();
      expect(asaas.createSubscription).not.toHaveBeenCalled();
    });
  });

  describe('syncValue', () => {
    it('empurra o preço recalculado para o Asaas', async () => {
      prisma.tenant.findUnique.mockResolvedValue({ asaas_subscription_id: 'sub_1' } as any);
      prisma.barberProfile.count.mockResolvedValue(4 as any);

      await service.syncValue(TENANT_ID);

      // 110 + 15 x 4 = 170.
      expect(asaas.updateSubscriptionValue).toHaveBeenCalledWith('sub_1', 170);
    });

    it('falha do gateway NÃO derruba a operação que a originou', async () => {
      // Desativar um barbeiro não pode falhar porque o Asaas estava fora.
      prisma.tenant.findUnique.mockResolvedValue({ asaas_subscription_id: 'sub_1' } as any);
      prisma.barberProfile.count.mockResolvedValue(1 as any);
      asaas.updateSubscriptionValue.mockRejectedValue(new Error('gateway fora'));
      const log = { warn: vi.fn() };

      await expect(service.syncValue(TENANT_ID, log)).resolves.toBeUndefined();
      expect(log.warn).toHaveBeenCalled();
    });

    it('barbearia sem assinatura é ignorada em silêncio', async () => {
      prisma.tenant.findUnique.mockResolvedValue({ asaas_subscription_id: null } as any);

      await service.syncValue(TENANT_ID);

      expect(asaas.updateSubscriptionValue).not.toHaveBeenCalled();
    });
  });

  describe('markOverdue', () => {
    it('marca o início da carência na primeira vez', async () => {
      prisma.tenant.findUnique.mockResolvedValue({
        subscription_status: 'ACTIVE',
        overdue_since: null,
      } as any);

      await service.markOverdue(TENANT_ID);

      const data = (prisma.tenant.update as any).mock.calls[0][0].data;
      expect(data.subscription_status).toBe('OVERDUE');
      expect(data.overdue_since).toBeInstanceOf(Date);
    });

    it('NÃO empurra a carência ao reprocessar o mesmo webhook', async () => {
      // O Asaas reenvia webhooks. Se cada reenvio reiniciasse o prazo, a
      // barbearia ficaria inadimplente para sempre sem nunca ser suspensa.
      const inicio = new Date('2026-02-01T10:00:00.000Z');
      prisma.tenant.findUnique.mockResolvedValue({
        subscription_status: 'OVERDUE',
        overdue_since: inicio,
      } as any);

      await service.markOverdue(TENANT_ID);

      expect((prisma.tenant.update as any).mock.calls[0][0].data.overdue_since).toBe(inicio);
    });

    it('não rebaixa quem já está suspenso', async () => {
      prisma.tenant.findUnique.mockResolvedValue({
        subscription_status: 'SUSPENDED',
        overdue_since: new Date(),
      } as any);

      await service.markOverdue(TENANT_ID);

      expect(prisma.tenant.update).not.toHaveBeenCalled();
    });
  });

  describe('markPaid', () => {
    it('religa a página pública de quem NÓS suspendemos', async () => {
      prisma.tenant.findUnique.mockResolvedValue({ subscription_status: 'SUSPENDED' } as any);

      await service.markPaid(TENANT_ID);

      expect((prisma.tenant.update as any).mock.calls[0][0].data).toMatchObject({
        subscription_status: 'ACTIVE',
        overdue_since: null,
        is_active: true,
      });
    });

    it('NÃO religa barbearia desativada à mão pela plataforma', async () => {
      // Quem foi desativado por decisão nossa não volta sozinho só porque pagou.
      prisma.tenant.findUnique.mockResolvedValue({ subscription_status: 'OVERDUE' } as any);

      await service.markPaid(TENANT_ID);

      expect((prisma.tenant.update as any).mock.calls[0][0].data).not.toHaveProperty('is_active');
    });
  });

  describe('suspendExpired', () => {
    const agora = new Date('2026-02-10T12:00:00.000Z');

    it(`suspende quem passou dos ${GRACE_DAYS} dias`, async () => {
      prisma.tenant.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }] as any);

      const ids = await service.suspendExpired(agora);

      expect(ids).toEqual(['a', 'b']);
      expect((prisma.tenant.updateMany as any).mock.calls[0][0].data).toMatchObject({
        subscription_status: 'SUSPENDED',
        is_active: false,
      });
    });

    it('busca pelo limite exato da carência', async () => {
      prisma.tenant.findMany.mockResolvedValue([] as any);

      await service.suspendExpired(agora);

      const where = (prisma.tenant.findMany as any).mock.calls[0][0].where;
      expect(where.subscription_status).toBe('OVERDUE');
      expect(where.overdue_since.lte).toEqual(
        new Date(agora.getTime() - GRACE_DAYS * DAY_MS),
      );
    });

    it('sem ninguém vencido, não escreve no banco', async () => {
      prisma.tenant.findMany.mockResolvedValue([] as any);

      expect(await service.suspendExpired(agora)).toEqual([]);
      expect(prisma.tenant.updateMany).not.toHaveBeenCalled();
    });
  });
});
