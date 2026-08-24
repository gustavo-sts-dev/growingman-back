import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TenantService } from './tenant.service';
import { env } from '../../../config/env';
import { asaasService } from '../../payments/services/asaas.service';
import {
  ITenantRepository,
  OwnerTenant,
  CreateTenantWithAdminParams,
} from '../repositories/tenant.repository';
import { Prisma } from '@prisma/client';
import { referralService } from '../services/referral.service';
import {
  SUBSCRIPTION_BASE_PRICE,
  SUBSCRIPTION_PRICE_PER_BARBER,
} from '../subscription-pricing';

// Asaas é chamado no onboarding; mockamos para não tocar rede.
// O programa de indicação é outra unidade e fala com o banco direto; aqui
// interessa só que o preço exibido considera os descontos vigentes.
vi.mock('../services/referral.service', () => ({
  referralService: {
    activeDiscounts: vi.fn().mockResolvedValue({ percents: [], amounts: [] }),
    codigoValido: vi.fn().mockResolvedValue(false),
    registerReferral: vi.fn().mockResolvedValue('ref-1'),
  },
}));

vi.mock('../../payments/services/asaas.service', () => ({
  asaasService: {
    createCustomer: vi.fn().mockResolvedValue({ id: 'cust-1' }),
    createSubscription: vi.fn().mockResolvedValue({ id: 'sub-1' }),
    listSubscriptionPayments: vi.fn().mockResolvedValue([{ id: 'pay-1', invoiceUrl: 'u' }]),
    getPixQrCode: vi.fn().mockResolvedValue({ encodedImage: 'img', payload: 'p' }),
    deleteSubscription: vi.fn().mockResolvedValue(undefined),
  },
}));

class FakeTenantRepository implements ITenantRepository {
  slugs = new Set<string>();
  updated?: Prisma.TenantUpdateInput;
  owner: OwnerTenant = { id: 't1', mp_access_token: null } as unknown as OwnerTenant;

  async slugExists(slug: string) {
    return this.slugs.has(slug);
  }
  async slugTakenByOther(slug: string) {
    return this.slugs.has(slug);
  }
  /** Quantas barbearias já existem — controla a cortesia de lançamento. */
  tenantCount = 0;
  async countTenants() {
    return this.tenantCount;
  }
  /** Profissionais ativos — entram no cálculo da mensalidade. */
  activeBarbers = 0;
  async countActiveBarbers() {
    return this.activeBarbers;
  }
  /** Guarda os params para os testes inspecionarem o que foi gravado. */
  created?: CreateTenantWithAdminParams;
  async createTenantWithAdmin(p: CreateTenantWithAdminParams) {
    this.created = p;
    return { tenantId: 't-new', userId: 'u-new' };
  }
  async findPublicBySlug() {
    return null;
  }
  async findOwnerById() {
    return this.owner;
  }
  async update(_id: string, data: Prisma.TenantUpdateInput) {
    this.updated = data;
    return { ...this.owner, ...data } as OwnerTenant;
  }
}

const onboardInput = {
  adminName: 'Dono',
  adminEmail: 'dono@x.com',
  adminCpfCnpj: '12345678901',
  adminPassword: 'segredo123',
  tenantName: 'Barbearia X',
  tenantSlug: 'barbearia-x',
} as any;

describe('TenantService (repositório em memória)', () => {
  let repo: FakeTenantRepository;
  let service: TenantService;
  let billingOriginal: boolean;

  beforeEach(() => {
    repo = new FakeTenantRepository();
    service = new TenantService(repo);

    // `BILLING_ENABLED` depende de NODE_ENV (falso em test). Cada teste declara
    // o valor que exercita, e o afterEach devolve o original.
    billingOriginal = env.BILLING_ENABLED;
    vi.clearAllMocks();
  });

  afterEach(() => {
    env.BILLING_ENABLED = billingOriginal;
  });

  it('onboardSaaS rejeita slug já existente (400)', async () => {
    repo.slugs.add('barbearia-x');
    await expect(service.onboardSaaS(onboardInput)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('onboardSaaS cria tenant + admin e devolve os ids', async () => {
    env.BILLING_ENABLED = true;
    repo.tenantCount = 5; // vagas de lançamento esgotadas: fluxo pago normal
    const result = await service.onboardSaaS(onboardInput);
    expect(result).toMatchObject({
      success: true,
      tenantId: 't-new',
      userId: 'u-new',
      billingRequired: true,
    });
    expect(result.payment).not.toBeNull();
  });

  it.each([0, 1, 4])(
    'onboardSaaS dá 3 meses de cortesia quando já existem %i barbearias',
    async (existentes) => {
      env.BILLING_ENABLED = true;
      repo.tenantCount = existentes;

      const result = await service.onboardSaaS(onboardInput);

      expect(result.billingRequired).toBe(false);
      expect(result.trialMonths).toBe(3);

      // A data gravada é ~3 meses à frente (tolerância de 1 dia).
      const gravado = repo.created?.trialEndsAt as Date;
      const esperado = new Date();
      esperado.setMonth(esperado.getMonth() + 3);
      expect(Math.abs(gravado.getTime() - esperado.getTime())).toBeLessThan(24 * 60 * 60 * 1000);
      expect(result.trialEndsAt).toBe(gravado.toISOString());

      // A assinatura É criada na cortesia — com o primeiro vencimento no FIM do
      // trial. É o que faz a cobrança começar sozinha depois dos 3 meses, sem
      // depender de uma rotina que precisaria guardar o CPF do dono e rodar uma
      // única vez, meses após o cadastro.
      expect(asaasService.createSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ nextDueDate: gravado }),
      );

      // Mas nada a pagar hoje: sem PIX na tela de cadastro.
      expect(result.payment).not.toBeNull();
      expect(result.payment).not.toHaveProperty('qrCodePayload');
      expect(asaasService.getPixQrCode).not.toHaveBeenCalled();
    },
  );

  it('onboardSaaS cobra a partir da 6ª barbearia', async () => {
    env.BILLING_ENABLED = true;
    repo.tenantCount = 5;

    const result = await service.onboardSaaS(onboardInput);

    expect(result.billingRequired).toBe(true);
    expect(result.payment).not.toBeNull();
    expect(result.trialEndsAt).toBeNull();
    expect(result.trialMonths).toBeNull();
    expect(repo.created?.trialEndsAt).toBeNull();
    expect(asaasService.createSubscription).toHaveBeenCalled();
    // Quem entra pagando recebe o PIX na hora.
    expect(result.payment).toHaveProperty('qrCodePayload');
  });

  it('quem entra por indicação já paga menos na PRIMEIRA fatura', async () => {
    // O abatimento é o incentivo para assinar: chegar só na segunda cobrança
    // seria chegar tarde. E o valor da assinatura é fixado na criação no Asaas.
    env.BILLING_ENABLED = true;
    repo.tenantCount = 5;
    vi.mocked(referralService.codigoValido).mockResolvedValue(true);

    const result = await service.onboardSaaS({
      ...onboardInput,
      referralCode: 'ABC12345',
    } as any);

    // 70 de base menos os 15 do bônus.
    expect(asaasService.createSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ value: 55 }),
    );
    expect((result.payment as any).value).toBe(55);
  });

  it('sem código válido, cobra o valor cheio', async () => {
    env.BILLING_ENABLED = true;
    repo.tenantCount = 5;
    vi.mocked(referralService.codigoValido).mockResolvedValue(false);

    await service.onboardSaaS({ ...onboardInput, referralCode: 'NAOEXISTE' } as any);

    expect(asaasService.createSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ value: 70 }),
    );
  });

  it('onboardSaaS dispensa a cobrança quando BILLING_ENABLED está desligada', async () => {
    env.BILLING_ENABLED = false;
    repo.tenantCount = 5; // sem cortesia: quem dispensa aqui é a flag de ambiente
    const result = await service.onboardSaaS(onboardInput);
    expect(result).toMatchObject({
      success: true,
      tenantId: 't-new',
      userId: 'u-new',
      billingRequired: false,
    });
    expect(result.payment).toBeNull();
    // O Asaas não pode ser tocado: é justamente essa dependência que o modo dispensa.
    expect(asaasService.createCustomer).not.toHaveBeenCalled();
    expect(asaasService.createSubscription).not.toHaveBeenCalled();
  });

  it('getSubscriptionPricing deriva a mensalidade dos profissionais ativos', async () => {
    repo.activeBarbers = 4;
    await expect(service.getSubscriptionPricing('t1')).resolves.toMatchObject({
      activeBarbers: 4,
      total: SUBSCRIPTION_BASE_PRICE + SUBSCRIPTION_PRICE_PER_BARBER * 4,
    });
  });

  it('updateMyTenant rejeita slug em uso por outro (409)', async () => {
    repo.slugs.add('tomado');
    await expect(
      service.updateMyTenant('t1', { slug: 'tomado' } as any),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('updateMyTenant grava só campos da allowlist e ignora "" nos truthy', async () => {
    await service.updateMyTenant('t1', { name: 'Novo', theme_bg: '', logo_url: null } as any);
    // name (truthy) entra; theme_bg "" é ignorado; logo_url null (defined) entra.
    expect(repo.updated).toMatchObject({ name: 'Novo', logo_url: null });
    expect(repo.updated).not.toHaveProperty('theme_bg');
  });

  it('respostas nunca expõem mp_access_token cru — derivam mp_connected', async () => {
    repo.owner = { id: 't1', name: 'X', mp_access_token: 'SECRET' } as unknown as OwnerTenant;
    const result = await service.getMyTenant('t1');
    expect(result).not.toHaveProperty('mp_access_token');
    expect(result).toMatchObject({ mp_connected: true });
  });
});
