import { describe, it, expect, beforeEach } from 'vitest';
import { BarberService } from './barber.service';
import { AppError } from '../../../shared/errors/AppError';
import {
  IBarberRepository,
  BarberWithProfile,
  BarberListFilters,
  CreateBarberData,
  UpdateBarberData,
  BarberStatItem,
} from '../repositories/barber.repository';

/**
 * Fake em memória de IBarberRepository. Testa a regra de negócio (unicidade de
 * e-mail, fallback de comissão, soft/hard delete, DTO sem password_hash) SEM
 * Prisma e sem banco — o payoff do padrão Repository + DIP.
 */
// No fake, default_commission_rate é number|null (não Decimal). O serviço só faz
// Number(...) sobre esse campo, então funciona; tipamos a lista de forma frouxa e
// devolvemos via cast unknown→BarberWithProfile na fronteira da interface.
type FakeBarber = {
  id: string;
  tenant_id: string;
  name: string;
  email: string | null;
  phone: string;
  barber_profile: { is_active: boolean; default_commission_rate: number | null; avatar_url: string | null } | null;
};

class InMemoryBarberRepository implements IBarberRepository {
  barbers: FakeBarber[] = [];
  history = new Map<string, number>();
  globalRate = 30;
  statItems: BarberStatItem[] = [];
  private seq = 1;

  async findMany(tenantId: string, filters: BarberListFilters): Promise<BarberWithProfile[]> {
    return this.barbers.filter(
      (b) =>
        b.tenant_id === tenantId &&
        (filters.isActive === undefined || (b.barber_profile?.is_active ?? false) === filters.isActive) &&
        (!filters.search || b.name.toLowerCase().includes(filters.search.toLowerCase())),
    ) as unknown as BarberWithProfile[];
  }
  async findById(id: string, tenantId: string): Promise<BarberWithProfile | null> {
    return (this.barbers.find((b) => b.id === id && b.tenant_id === tenantId) ?? null) as unknown as BarberWithProfile | null;
  }
  async emailInUse(tenantId: string, email: string, excludeId?: string): Promise<boolean> {
    return this.barbers.some((b) => b.tenant_id === tenantId && b.email === email && b.id !== excludeId);
  }
  async create(data: CreateBarberData): Promise<BarberWithProfile> {
    const b: FakeBarber = {
      id: `barber-${this.seq++}`,
      tenant_id: data.tenantId,
      name: data.name,
      email: data.email,
      phone: data.phone,
      barber_profile: {
        is_active: true,
        default_commission_rate: data.commissionRate ?? null,
        avatar_url: data.avatarUrl ?? null,
      },
    };
    this.barbers.push(b);
    return b as unknown as BarberWithProfile;
  }
  async update(id: string, _tenantId: string, data: UpdateBarberData): Promise<BarberWithProfile> {
    const b = this.barbers.find((x) => x.id === id)!;
    if (data.name !== undefined) b.name = data.name;
    if (data.email !== undefined) b.email = data.email;
    if (data.phone !== undefined) b.phone = data.phone;
    if (b.barber_profile) {
      if (data.isActive !== undefined) b.barber_profile.is_active = data.isActive;
      if (data.commissionRate !== undefined) b.barber_profile.default_commission_rate = data.commissionRate;
      if (data.avatarUrl !== undefined) b.barber_profile.avatar_url = data.avatarUrl;
    }
    return b as unknown as BarberWithProfile;
  }
  async getGlobalCommissionRate(): Promise<number> {
    return this.globalRate;
  }
  async getProfileForStats(id: string, tenantId: string) {
    const b = this.barbers.find((x) => x.id === id && x.tenant_id === tenantId);
    if (!b) return null;
    const rate = b.barber_profile?.default_commission_rate;
    return { commissionRate: rate === null || rate === undefined ? null : Number(rate) };
  }
  async findStatItems(): Promise<BarberStatItem[]> {
    return this.statItems;
  }
  async countHistory(id: string): Promise<number> {
    return this.history.get(id) ?? 0;
  }
  async deactivate(id: string): Promise<void> {
    const b = this.barbers.find((x) => x.id === id);
    if (b?.barber_profile) b.barber_profile.is_active = false;
  }
  async hardDelete(id: string): Promise<void> {
    this.barbers = this.barbers.filter((b) => b.id !== id);
  }
}

const TENANT = 'tenant-1';
const baseCreate = {
  fullName: 'Barbeiro Teste',
  email: 'b@example.com',
  phone: '11999999999',
  password: 'segredo123',
} as any;

describe('BarberService (repositório em memória — sem Prisma)', () => {
  let repo: InMemoryBarberRepository;
  let service: BarberService;
  let syncCalls: string[];

  beforeEach(() => {
    repo = new InMemoryBarberRepository();
    syncCalls = [];
    // Dublê da sincronização de mensalidade: mantém a suíte sem Prisma e ainda
    // permite afirmar QUANDO o valor da assinatura precisa ser recalculado.
    service = new BarberService(repo, async (tenantId) => {
      syncCalls.push(tenantId);
    });
  });

  it('create() devolve DTO sem password_hash e usa a comissão informada', async () => {
    const result = await service.create(TENANT, { ...baseCreate, commissionPercentage: 45 });
    expect(result).not.toHaveProperty('password_hash');
    expect(result).toMatchObject({ name: 'Barbeiro Teste', isActive: true, commissionPercentage: 45 });
  });

  it('create() cai na comissão GLOBAL do tenant quando não informada', async () => {
    repo.globalRate = 30;
    const result = await service.create(TENANT, baseCreate);
    expect(result.commissionPercentage).toBe(30);
  });

  it('create() rejeita e-mail duplicado (409)', async () => {
    await service.create(TENANT, baseCreate);
    await expect(service.create(TENANT, baseCreate)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('getById() lança 404 quando não existe', async () => {
    await expect(service.getById('nope', TENANT)).rejects.toBeInstanceOf(AppError);
  });

  it('update() rejeita trocar para e-mail já usado por outro barbeiro (409)', async () => {
    await service.create(TENANT, { ...baseCreate, email: 'a@x.com' });
    const b = await service.create(TENANT, { ...baseCreate, email: 'b@x.com' });
    await expect(
      service.update(b.id, TENANT, { email: 'a@x.com' } as any),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  // A mensalidade é base + valor por profissional ATIVO. Sem esta sincronização
  // a barbearia cresce e segue pagando o valor antigo — em silêncio, porque
  // nada no sistema compara o que ela tem com o que ela paga.
  it('cadastrar profissional recalcula a mensalidade', async () => {
    await service.create(TENANT, baseCreate);
    expect(syncCalls).toEqual([TENANT]);
  });

  it('desativar profissional recalcula a mensalidade', async () => {
    const b = await service.create(TENANT, baseCreate);
    syncCalls = [];

    await service.update(b.id, TENANT, { isActive: false } as any);

    expect(syncCalls).toEqual([TENANT]);
  });

  it('editar nome NÃO gasta chamada ao gateway', async () => {
    const b = await service.create(TENANT, baseCreate);
    syncCalls = [];

    await service.update(b.id, TENANT, { fullName: 'Outro Nome' } as any);

    // Renomear não muda a contagem de ativos: cobrar o Asaas aqui seria só
    // latência e risco de rate limit.
    expect(syncCalls).toEqual([]);
  });

  it('os dois caminhos de delete recalculam a mensalidade', async () => {
    const semHistorico = await service.create(TENANT, baseCreate);
    const comHistorico = await service.create(TENANT, { ...baseCreate, email: 'outro@x.com' });
    repo.history.set(comHistorico.id, 5);
    syncCalls = [];

    await service.delete(semHistorico.id, TENANT); // hard delete
    await service.delete(comHistorico.id, TENANT); // soft delete

    expect(syncCalls).toEqual([TENANT, TENANT]);
  });

  it('delete() faz HARD delete sem histórico', async () => {
    const b = await service.create(TENANT, baseCreate);
    const res = await service.delete(b.id, TENANT);
    expect(res).toEqual({ softDeleted: false });
    expect(repo.barbers).toHaveLength(0);
  });

  it('delete() faz SOFT delete com histórico', async () => {
    const b = await service.create(TENANT, baseCreate);
    repo.history.set(b.id, 5);
    const res = await service.delete(b.id, TENANT);
    expect(res).toEqual({ softDeleted: true });
    expect(repo.barbers[0].barber_profile?.is_active).toBe(false);
  });

  it('getStats() lança 404 quando o barbeiro não tem profile', async () => {
    await expect(service.getStats('nope', TENANT)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('getStats() soma receita/comissão só dos itens COMPLETED', async () => {
    const b = await service.create(TENANT, { ...baseCreate, commissionPercentage: 50 });
    repo.statItems = [
      { price_charged: 100, commission_rate_applied: 50, status: 'COMPLETED' },
      { price_charged: 80, commission_rate_applied: 50, status: 'CANCELLED' },
      { price_charged: 40, commission_rate_applied: null, status: 'COMPLETED' },
    ];
    const stats = await service.getStats(b.id, TENANT);
    expect(stats.totalBookings).toBe(3);
    expect(stats.completedBookings).toBe(2);
    expect(stats.cancelledBookings).toBe(1);
    expect(stats.totalRevenue).toBe(140); // 100 + 40
    // 100*0.5 + 40*0.5 (rate null → cai na do profile = 50) = 70
    expect(stats.estimatedCommission).toBe(70);
  });
});
