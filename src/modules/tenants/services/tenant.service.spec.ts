import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TenantService } from './tenant.service';
import {
  ITenantRepository,
  OwnerTenant,
  CreateTenantWithAdminParams,
} from '../repositories/tenant.repository';
import { Prisma } from '@prisma/client';

// Asaas é chamado no onboarding; mockamos para não tocar rede.
vi.mock('../../payments/services/asaas.service', () => ({
  asaasService: {
    createTenantSubaccount: vi.fn().mockResolvedValue({ walletId: 'w1', apiKey: 'k1' }),
    createCustomer: vi.fn().mockResolvedValue({ id: 'cust-1' }),
    createPixPayment: vi.fn().mockResolvedValue({ id: 'pay-1', invoiceUrl: 'u' }),
    getPixQrCode: vi.fn().mockResolvedValue({ encodedImage: 'img', payload: 'p' }),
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
  async createTenantWithAdmin(_p: CreateTenantWithAdminParams) {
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

  beforeEach(() => {
    repo = new FakeTenantRepository();
    service = new TenantService(repo);
  });

  it('onboardSaaS rejeita slug já existente (400)', async () => {
    repo.slugs.add('barbearia-x');
    await expect(service.onboardSaaS(onboardInput)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('onboardSaaS cria tenant + admin e devolve os ids', async () => {
    const result = await service.onboardSaaS(onboardInput);
    expect(result).toMatchObject({ success: true, tenantId: 't-new', userId: 'u-new' });
    expect(result.payment).not.toBeNull();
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
