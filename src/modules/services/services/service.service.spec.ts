import { describe, it, expect, beforeEach } from 'vitest';
import { CatalogItem, Prisma } from '@prisma/client';
import { ServiceService } from './service.service';
import { AppError } from '../../../shared/errors/AppError';
import {
  IServiceRepository,
  ServiceListFilters,
  CreateServiceData,
  UpdateServiceData,
} from '../repositories/service.repository';

/**
 * Fake em memória de IServiceRepository. O grande ganho do padrão Repository+DIP:
 * a regra de negócio é testada com um objeto simples, SEM mockar Prisma e SEM
 * banco. Se a interface for respeitada, o serviço funciona com qualquer impl.
 */
class InMemoryServiceRepository implements IServiceRepository {
  items: CatalogItem[] = [];
  usage = new Map<string, number>();
  private seq = 1;

  private make(partial: Partial<CatalogItem>): CatalogItem {
    return {
      id: `svc-${this.seq++}`,
      tenant_id: 'tenant-1',
      type: 'SERVICE',
      name: 'X',
      description: null,
      base_price: new Prisma.Decimal(0),
      duration_minutes: 30,
      category: 'OUTROS',
      fidelity_points_earned: 0,
      stock_quantity: 0,
      is_active: true,
      created_at: new Date(),
      updated_at: new Date(),
      ...partial,
    } as CatalogItem;
  }

  async findMany(tenantId: string, filters: ServiceListFilters): Promise<CatalogItem[]> {
    return this.items.filter(
      (s) =>
        s.tenant_id === tenantId &&
        (filters.isActive === undefined || s.is_active === filters.isActive) &&
        (!filters.category || s.category === filters.category) &&
        (!filters.name || s.name.toLowerCase().includes(filters.name.toLowerCase())),
    );
  }
  async findActiveProducts(tenantId: string): Promise<CatalogItem[]> {
    return this.items.filter(
      (i) => i.tenant_id === tenantId && i.type === 'PRODUCT' && i.is_active,
    );
  }
  async findById(id: string, tenantId: string): Promise<CatalogItem | null> {
    return this.items.find((s) => s.id === id && s.tenant_id === tenantId) ?? null;
  }
  async findByName(tenantId: string, name: string, excludeId?: string): Promise<CatalogItem | null> {
    return (
      this.items.find(
        (s) => s.tenant_id === tenantId && s.name === name && s.id !== excludeId,
      ) ?? null
    );
  }
  async create(data: CreateServiceData): Promise<CatalogItem> {
    const item = this.make({
      tenant_id: data.tenantId,
      name: data.name,
      description: data.description,
      base_price: data.price,
      duration_minutes: data.durationMinutes,
      category: data.category,
      fidelity_points_earned: data.fidelityPoints,
      is_active: data.isActive,
    });
    this.items.push(item);
    return item;
  }
  async update(id: string, data: UpdateServiceData): Promise<CatalogItem> {
    const item = this.items.find((s) => s.id === id)!;
    if (data.name !== undefined) item.name = data.name;
    if (data.isActive !== undefined) item.is_active = data.isActive;
    if (data.category !== undefined) item.category = data.category;
    return item;
  }
  async softDelete(id: string): Promise<CatalogItem> {
    const item = this.items.find((s) => s.id === id)!;
    item.is_active = false;
    return item;
  }
  async hardDelete(id: string): Promise<void> {
    this.items = this.items.filter((s) => s.id !== id);
  }
  async countUsage(id: string): Promise<number> {
    return this.usage.get(id) ?? 0;
  }
}

describe('ServiceService (com repositório em memória — sem Prisma)', () => {
  let repo: InMemoryServiceRepository;
  let service: ServiceService;

  beforeEach(() => {
    repo = new InMemoryServiceRepository();
    service = new ServiceService(repo); // injeta o fake via construtor (DIP)
  });

  const baseCreate = {
    name: 'Corte',
    price: 50,
    duration: 30,
  } as any;

  it('create() persiste com os defaults de domínio e categoria em UPPERCASE', async () => {
    const created = await service.create('tenant-1', { ...baseCreate, category: 'cabelo' });
    expect(created.name).toBe('Corte');
    expect(created.category).toBe('CABELO');
    expect(created.is_active).toBe(true);
    expect(Number(created.base_price)).toBe(50);
    expect(repo.items).toHaveLength(1);
  });

  it('create() rejeita nome duplicado no mesmo tenant (409)', async () => {
    await service.create('tenant-1', baseCreate);
    await expect(service.create('tenant-1', baseCreate)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('getById() lança 404 quando não existe no tenant', async () => {
    await expect(service.getById('nope', 'tenant-1')).rejects.toBeInstanceOf(AppError);
  });

  it('getAll() aplica o filtro de categoria (normalizado para UPPERCASE)', async () => {
    await service.create('tenant-1', { ...baseCreate, name: 'Corte', category: 'cabelo' });
    await service.create('tenant-1', { ...baseCreate, name: 'Barba', category: 'barba' });
    const result = await service.getAll('tenant-1', { category: 'cabelo' } as any);
    expect(result.map((s) => s.name)).toEqual(['Corte']);
  });

  it('delete() faz HARD delete quando o serviço nunca foi usado', async () => {
    const s = await service.create('tenant-1', baseCreate);
    const res = await service.delete(s.id, 'tenant-1');
    expect(res).toEqual({ softDeleted: false });
    expect(repo.items).toHaveLength(0);
  });

  it('delete() faz SOFT delete quando há histórico de uso', async () => {
    const s = await service.create('tenant-1', baseCreate);
    repo.usage.set(s.id, 3); // simula 3 agendamentos usando o serviço
    const res = await service.delete(s.id, 'tenant-1');
    expect(res).toEqual({ softDeleted: true });
    expect(repo.items).toHaveLength(1);
    expect(repo.items[0].is_active).toBe(false);
  });

  it('update() rejeita renomear para um nome já usado por OUTRO serviço', async () => {
    await service.create('tenant-1', { ...baseCreate, name: 'Corte' });
    const barba = await service.create('tenant-1', { ...baseCreate, name: 'Barba' });
    await expect(
      service.update(barba.id, 'tenant-1', { name: 'Corte' } as any),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('getPublicProducts (vitrine da página pública)', () => {
  let repo: InMemoryServiceRepository;
  let service: ServiceService;

  beforeEach(() => {
    repo = new InMemoryServiceRepository();
    service = new ServiceService(repo);
  });

  /** Insere direto em `items`: interessa o filtro do serviço, não o do repositório. */
  const item = (over: Partial<CatalogItem>) => {
    repo.items.push({
      id: `i-${repo.items.length}`,
      tenant_id: 't1',
      type: 'PRODUCT',
      category: 'OUTROS',
      name: 'Item',
      description: null,
      image_url: null,
      base_price: new Prisma.Decimal(0),
      duration_minutes: 0,
      fidelity_points_earned: 0,
      stock_quantity: 0,
      is_active: true,
      created_at: new Date(),
      ...over,
    } as CatalogItem);
  };
  const produto = item;

  it('devolve só produtos, nunca serviços', async () => {
    produto({ id: 'p1', name: 'Pomada', stock_quantity: 5 });
    item({ id: 's1', type: 'SERVICE', name: 'Corte' });

    const r = await service.getPublicProducts('t1');

    expect(r.map((x) => x.id)).toEqual(['p1']);
  });

  it('esconde produto sem estoque', async () => {
    // Anunciar o que acabou só gera a conversa "não temos mais" no balcão.
    produto({ id: 'tem', name: 'Óleo', stock_quantity: 2 });
    produto({ id: 'zerado', name: 'Cera', stock_quantity: 0 });

    const r = await service.getPublicProducts('t1');

    expect(r.map((x) => x.id)).toEqual(['tem']);
  });

  it('NÃO expõe a quantidade em estoque', async () => {
    // Quantidade é informação de operação, não de vitrine.
    produto({ id: 'p1', name: 'Pomada', stock_quantity: 7 });

    const [r] = await service.getPublicProducts('t1');

    expect(r).not.toHaveProperty('stock_quantity');
    expect(Object.keys(r).sort()).toEqual(
      ['description', 'id', 'imageUrl', 'name', 'price'].sort(),
    );
  });

  it('não vaza produto de outra barbearia', async () => {
    produto({ id: 'meu', name: 'Pomada', stock_quantity: 3 });
    produto({ id: 'alheio', name: 'Outro', stock_quantity: 3, tenant_id: 't2' });

    const r = await service.getPublicProducts('t1');

    expect(r.map((x) => x.id)).toEqual(['meu']);
  });

  it('preço vem como número, não Decimal', async () => {
    // O JSON da rota pública precisa de número; Decimal serializa como string.
    produto({ id: 'p1', name: 'Pomada', stock_quantity: 1, base_price: new Prisma.Decimal(39.9) });

    const [r] = await service.getPublicProducts('t1');

    expect(typeof r.price).toBe('number');
    expect(r.price).toBe(39.9);
  });
});
