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
    grantLaunchDiscount: vi.fn().mockResolvedValue(undefined),
  },
}));

/*
  O cadastro passou a ser em duas etapas: `initiateOnboarding` guarda o payload
  no Redis e manda o e-mail; `confirmOnboarding(token)` é que cria a barbearia.
  Este dublê guarda em memória, para o teste exercitar a segunda etapa — que é
  onde vivem a assinatura e o desconto.
*/
const redisFake = {
  loja: new Map<string, string>(),
  get: vi.fn(async (k: string) => redisFake.loja.get(k) ?? null),
  set: vi.fn(async (k: string, v: string) => { redisFake.loja.set(k, v); return 'OK'; }),
  del: vi.fn(async (k: string) => { redisFake.loja.delete(k); return 1; }),
};

vi.mock('../../../config/redis-client', () => ({
  connectRedis: vi.fn(async () => redisFake),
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
  emails = new Set<string>();
  async emailExists(email: string) {
    return this.emails.has(email);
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
  /** Roda as duas etapas do cadastro e devolve o resultado da confirmação. */
  const cadastrar = async (dados: unknown = onboardInput) => {
    redisFake.loja.clear();
    await service.initiateOnboarding(dados as never);
    // O token é a chave gravada com o prefixo de cadastro pendente.
    const chave = [...redisFake.loja.keys()].find((k) => k.startsWith('pending-onboarding:'));
    return service.confirmOnboarding(chave!.replace('pending-onboarding:', ''));
  };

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
    await expect(cadastrar()).rejects.toMatchObject({ statusCode: 400 });
  });

  it('onboardSaaS cria tenant + admin e devolve os ids', async () => {
    env.BILLING_ENABLED = true;
    repo.tenantCount = 5; // vagas de lançamento esgotadas: fluxo pago normal
    const result = await cadastrar();
    expect(result).toMatchObject({
      success: true,
      tenantId: 't-new',
      userId: 'u-new',
      billingRequired: true,
    });
    expect(result.payment).not.toBeNull();
  });

  it.each([0, 1, 4])(
    'piloto: com %i barbearias existentes, paga METADE desde a primeira fatura',
    async (existentes) => {
      env.BILLING_ENABLED = true;
      repo.tenantCount = existentes;

      const result = await cadastrar();

      // 70 de base, metade = 35.
      expect(asaasService.createSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ value: SUBSCRIPTION_BASE_PRICE / 2 }),
      );
      expect(result.pilot).toEqual({ percent: 50, months: 3 });

      // Piloto agora é cliente pagante: PIX na tela e cobrança em 3 dias.
      expect(result.billingRequired).toBe(true);
      expect(result.payment).toHaveProperty('qrCodePayload');

      // E NÃO é mais período gratuito: sem data de fim de cortesia.
      expect(repo.created?.trialEndsAt).toBeNull();

      // O desconto é gravado com prazo, na mesma tabela que já sabe expirar e
      // reajustar a assinatura no Asaas.
      expect(referralService.grantLaunchDiscount).toHaveBeenCalledWith(
        expect.any(String),
        50,
        3,
      );
    },
  );

  it('a partir da 6ª barbearia não há desconto de piloto', async () => {
    env.BILLING_ENABLED = true;
    repo.tenantCount = 5;

    const result = await cadastrar();

    expect(result.billingRequired).toBe(true);
    expect(result.pilot).toBeNull();
    expect(referralService.grantLaunchDiscount).not.toHaveBeenCalled();
    expect(result.payment).not.toBeNull();
    // `trialEndsAt`/`trialMonths` saíram da resposta: não existe mais período
    // gratuito, e a coluna fica nula para toda barbearia nova.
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

    const result = await cadastrar({ ...onboardInput, referralCode: 'ABC12345' });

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

    await cadastrar({ ...onboardInput, referralCode: 'NAOEXISTE' });

    expect(asaasService.createSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ value: 70 }),
    );
  });

  it('onboardSaaS dispensa a cobrança quando BILLING_ENABLED está desligada', async () => {
    env.BILLING_ENABLED = false;
    repo.tenantCount = 5; // sem cortesia: quem dispensa aqui é a flag de ambiente
    const result = await cadastrar();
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
