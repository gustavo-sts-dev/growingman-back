import { CatalogItem, Prisma } from '@prisma/client';
import { prisma } from '../../../shared/plugins/prisma';

/**
 * Filtros de listagem de serviços, já normalizados pela camada de serviço
 * (o repositório não conhece a forma do request/DTO — só dados de consulta).
 */
export interface ServiceListFilters {
  isActive?: boolean;
  category?: string; // já em UPPERCASE quando presente
  name?: string;
}

/**
 * Dados para criar um serviço no catálogo. Campos já traduzidos para o domínio
 * de persistência (ex.: price → Decimal, category em UPPERCASE) pela camada de
 * serviço, de modo que o repositório apenas grava.
 */
export interface CreateServiceData {
  tenantId: string;
  name: string;
  description: string | null;
  imageUrl?: string | null;
  price: Prisma.Decimal;
  durationMinutes: number;
  category: string;
  fidelityPoints: number;
  isActive: boolean;
}

/** Campos atualizáveis de um serviço (todos opcionais — update parcial). */
export interface UpdateServiceData {
  name?: string;
  description?: string | null;
  imageUrl?: string | null;
  price?: Prisma.Decimal;
  durationMinutes?: number;
  category?: string;
  fidelityPoints?: number;
  isActive?: boolean;
}

/**
 * ABSTRAÇÃO de acesso a dados de SERVIÇOS (DIP).
 *
 * A camada de serviço (regra de negócio) depende DESTA interface, não do Prisma.
 * Isso inverte a dependência: o negócio não sabe (nem se importa) se os dados
 * vêm de Postgres/Prisma, de um mock em teste, ou de outra fonte no futuro.
 * Toda a linguagem aqui é de DOMÍNIO (serviço, tenant, uso), não de ORM.
 */
export interface IServiceRepository {
  findMany(tenantId: string, filters: ServiceListFilters): Promise<CatalogItem[]>;
  findById(id: string, tenantId: string): Promise<CatalogItem | null>;
  /** Produtos ATIVOS à venda no balcão. Alimenta a vitrine da página pública. */
  findActiveProducts(tenantId: string): Promise<CatalogItem[]>;
  /** Busca por nome exato no tenant, opcionalmente excluindo um id (para update). */
  findByName(tenantId: string, name: string, excludeId?: string): Promise<CatalogItem | null>;
  create(data: CreateServiceData): Promise<CatalogItem>;
  update(id: string, data: UpdateServiceData): Promise<CatalogItem>;
  softDelete(id: string): Promise<CatalogItem>;
  hardDelete(id: string): Promise<void>;
  /** Quantas vezes o serviço já foi usado em agendamentos (decide soft vs hard delete). */
  countUsage(id: string, tenantId: string): Promise<number>;
}

/**
 * Implementação da porta de dados com Prisma. É a ÚNICA classe do módulo que
 * conhece o Prisma (SRP: só acesso a dados; sem regra de negócio, sem AppError).
 * Serviço é sempre `type: 'SERVICE'` e sempre escopado por `tenant_id`.
 */
export class PrismaServiceRepository implements IServiceRepository {
  async findMany(tenantId: string, filters: ServiceListFilters): Promise<CatalogItem[]> {
    const where: Prisma.CatalogItemWhereInput = {
      tenant_id: tenantId,
      type: 'SERVICE',
    };
    if (filters.isActive !== undefined) where.is_active = filters.isActive;
    if (filters.category) where.category = filters.category;
    if (filters.name) where.name = { contains: filters.name, mode: 'insensitive' };

    return prisma.catalogItem.findMany({
      where,
      orderBy: [{ is_active: 'desc' }, { name: 'asc' }],
    });
  }

  async findById(id: string, tenantId: string): Promise<CatalogItem | null> {
    return prisma.catalogItem.findFirst({
      where: { id, tenant_id: tenantId, type: 'SERVICE' },
    });
  }

  async findActiveProducts(tenantId: string): Promise<CatalogItem[]> {
    return prisma.catalogItem.findMany({
      where: { tenant_id: tenantId, type: 'PRODUCT', is_active: true },
      orderBy: { name: 'asc' },
    });
  }

  async findByName(tenantId: string, name: string, excludeId?: string): Promise<CatalogItem | null> {
    return prisma.catalogItem.findFirst({
      where: {
        name,
        tenant_id: tenantId,
        type: 'SERVICE',
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    });
  }

  async create(data: CreateServiceData): Promise<CatalogItem> {
    return prisma.catalogItem.create({
      data: {
        tenant_id: data.tenantId,
        type: 'SERVICE',
        name: data.name,
        description: data.description,
        image_url: data.imageUrl ?? null,
        base_price: data.price,
        duration_minutes: data.durationMinutes,
        category: data.category,
        fidelity_points_earned: data.fidelityPoints,
        is_active: data.isActive,
      },
    });
  }

  async update(id: string, data: UpdateServiceData): Promise<CatalogItem> {
    const patch: Prisma.CatalogItemUpdateInput = {};
    if (data.name !== undefined) patch.name = data.name;
    if (data.description !== undefined) patch.description = data.description;
    if (data.imageUrl !== undefined) patch.image_url = data.imageUrl;
    if (data.price !== undefined) patch.base_price = data.price;
    if (data.durationMinutes !== undefined) patch.duration_minutes = data.durationMinutes;
    if (data.category !== undefined) patch.category = data.category;
    if (data.fidelityPoints !== undefined) patch.fidelity_points_earned = data.fidelityPoints;
    if (data.isActive !== undefined) patch.is_active = data.isActive;

    return prisma.catalogItem.update({ where: { id }, data: patch });
  }

  async softDelete(id: string): Promise<CatalogItem> {
    return prisma.catalogItem.update({ where: { id }, data: { is_active: false } });
  }

  async hardDelete(id: string): Promise<void> {
    await prisma.catalogItem.delete({ where: { id } });
  }

  async countUsage(id: string, tenantId: string): Promise<number> {
    return prisma.bookingItem.count({
      where: { catalog_item_id: id, tenant_id: tenantId },
    });
  }
}

/** Instância padrão (produção) com a implementação Prisma. */
export const serviceRepository = new PrismaServiceRepository();
