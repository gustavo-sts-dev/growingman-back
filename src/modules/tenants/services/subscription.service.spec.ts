import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SubscriptionService, GRACE_DAYS } from './subscription.service';
import { prismaBase } from '../../../shared/plugins/prisma';
import { asaasService } from '../../payments/services/asaas.service';
import { referralService } from './referral.service';
import {
  SUBSCRIPTION_BASE_PRICE as BASE,
  SUBSCRIPTION_PRICE_PER_BARBER as POR_BARBEIRO,
} from '../subscription-pricing';

/** Derivado das constantes: mudar o preço não deve quebrar teste de fluxo. */
const bruto = (barbeiros: number) => BASE + POR_BARBEIRO * barbeiros;

vi.mock('../../../shared/plugins/prisma', () => ({
  prismaBase: {
    tenant: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    barberProfile: { count: vi.fn() },
    referral: { findUnique: vi.fn() },
  },
}));

// O programa de indicação é outra unidade: aqui interessa APENAS que o desconto
// dele entra no preço e que o pagamento dispara a confirmação.
vi.mock('./referral.service', () => ({
  referralService: {
    activeDiscounts: vi.fn().mockResolvedValue({ percents: [], amounts: [] }),
    confirmReferral: vi.fn(),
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
const referral = vi.mocked(referralService, true);

const TENANT_ID = 'tenant-1';
const DAY_MS = 24 * 60 * 60 * 1000;

describe('SubscriptionService', () => {
  let service: SubscriptionService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new SubscriptionService();
    referral.activeDiscounts.mockResolvedValue({ percents: [], amounts: [] });
    (prisma.referral.findUnique as any).mockResolvedValue(null);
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
      expect(asaas.createSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ customerId: 'cus_1', value: bruto(2) }),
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

      expect(asaas.updateSubscriptionValue).toHaveBeenCalledWith('sub_1', bruto(4));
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

  describe('desconto de indicação no preço', () => {
    it('abate os descontos ativos do valor enviado ao Asaas', async () => {
      prisma.tenant.findUnique.mockResolvedValue({ asaas_subscription_id: 'sub_1' } as any);
      prisma.barberProfile.count.mockResolvedValue(6 as any);
      referral.activeDiscounts.mockResolvedValue({ percents: [10, 10], amounts: [] });

      await service.syncValue(TENANT_ID);

      // Dois descontos de 10% sobre o bruto.
      expect(asaas.updateSubscriptionValue).toHaveBeenCalledWith(
        'sub_1',
        Number((bruto(6) * 0.8).toFixed(2)),
      );
    });

    it('cinco indicações levam a mensalidade à metade', async () => {
      prisma.tenant.findUnique.mockResolvedValue({ asaas_subscription_id: 'sub_1' } as any);
      prisma.barberProfile.count.mockResolvedValue(6 as any);
      referral.activeDiscounts.mockResolvedValue({ percents: [10, 10, 10, 10, 10], amounts: [] });

      await service.syncValue(TENANT_ID);

      // Teto do programa: cinco descontos de 10% = metade.
      expect(asaas.updateSubscriptionValue).toHaveBeenCalledWith(
        'sub_1',
        Number((bruto(6) * 0.5).toFixed(2)),
      );
    });
  });

  describe('markPaid → indicação', () => {
    it('primeiro pagamento do indicado dá o desconto a quem indicou', async () => {
      prisma.tenant.findUnique
        .mockResolvedValueOnce({ subscription_status: 'ACTIVE' } as any) // markPaid
        .mockResolvedValue({ asaas_subscription_id: 'sub_indicador' } as any); // syncValue
      (prisma.referral.findUnique as any).mockResolvedValue({
        referrer_tenant_id: 'quem-indicou',
        confirmed_at: null,
      });
      prisma.barberProfile.count.mockResolvedValue(0 as any);

      await service.markPaid(TENANT_ID);

      expect(referral.confirmReferral).toHaveBeenCalledWith(TENANT_ID);
      // O indicador passa a pagar menos já na próxima cobrança.
      expect(asaas.updateSubscriptionValue).toHaveBeenCalled();
    });

    it('pagamentos seguintes NÃO geram desconto novo', async () => {
      // O webhook repete todo mês; sem esta guarda, quem indicou uma barbearia
      // acumularia um desconto por mês até zerar a própria mensalidade.
      prisma.tenant.findUnique.mockResolvedValue({ subscription_status: 'ACTIVE' } as any);
      (prisma.referral.findUnique as any).mockResolvedValue({
        referrer_tenant_id: 'quem-indicou',
        confirmed_at: new Date('2026-01-01'),
      });

      await service.markPaid(TENANT_ID);

      expect(referral.confirmReferral).not.toHaveBeenCalled();
    });

    it('falha na indicação NÃO derruba a confirmação do pagamento', async () => {
      // O webhook devolveria 500 e o Asaas reprocessaria um pagamento correto.
      prisma.tenant.findUnique.mockResolvedValue({ subscription_status: 'ACTIVE' } as any);
      (prisma.referral.findUnique as any).mockRejectedValue(new Error('banco fora'));

      await expect(service.markPaid(TENANT_ID)).resolves.toBeUndefined();
      // O pagamento em si foi gravado antes de tudo isso.
      expect(prisma.tenant.update).toHaveBeenCalled();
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
