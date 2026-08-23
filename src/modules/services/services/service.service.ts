import { CatalogItem, Prisma } from '@prisma/client';
import { AppError } from '../../../shared/errors/AppError';
import {
  IServiceRepository,
  serviceRepository,
  ServiceListFilters,
  UpdateServiceData,
} from '../repositories/service.repository';
import type {
  CreateServiceInput,
  UpdateServiceInput,
  ServiceFilterInput,
} from '../schemas/service.schema';

/**
 * Regra de negócio do catálogo de SERVIÇOS.
 *
 * Responsabilidade ÚNICA (SRP): decisões de negócio — unicidade de nome, escolha
 * entre soft/hard delete, tradução do DTO da API para o formato de domínio. NÃO
 * conhece o Prisma: fala apenas com `IServiceRepository` (DIP), o que torna esta
 * classe testável com um repositório em memória, sem banco.
 *
 * Integridade financeira / LGPD: um serviço com histórico de vendas (booking_items)
 * NÃO é deletado fisicamente — vira soft-delete (is_active = false), preservando
 * relatórios e auditoria.
 */
export class ServiceService {
  // Injeção por construtor: em produção usa o repo Prisma (default); em teste,
  // um fake que implementa a mesma interface.
  constructor(private readonly repo: IServiceRepository = serviceRepository) {}

  async getAll(tenantId: string, filters: ServiceFilterInput = {}): Promise<CatalogItem[]> {
    const normalized: ServiceListFilters = {
      isActive: filters.isActive,
      category: filters.category ? filters.category.toUpperCase() : undefined,
      name: filters.name,
    };
    return this.repo.findMany(tenantId, normalized);
  }

  /**
   * Produtos à venda, para a vitrine da página pública.
   *
   * Sem estoque não entra: anunciar o que acabou só gera a conversa "não temos
   * mais" no balcão. O estoque em si NÃO é devolvido — quantidade disponível é
   * informação de operação, não de vitrine.
   */
  async getPublicProducts(tenantId: string) {
    const produtos = await this.repo.findActiveProducts(tenantId);

    return produtos
      .filter((p) => p.stock_quantity > 0)
      .map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        imageUrl: p.image_url,
        price: Number(p.base_price),
      }));
  }

  async getById(id: string, tenantId: string): Promise<CatalogItem> {
    const service = await this.repo.findById(id, tenantId);
    if (!service) throw new AppError('Serviço não encontrado', 404);
    return service;
  }

  async create(tenantId: string, data: CreateServiceInput): Promise<CatalogItem> {
    await this.assertNameAvailable(tenantId, data.name);

    return this.repo.create({
      tenantId,
      name: data.name,
      description: data.description ?? null,
      imageUrl: data.imageUrl,
      price: new Prisma.Decimal(data.price),
      durationMinutes: data.duration,
      category: (data.category ?? 'outros').toUpperCase(),
      fidelityPoints: data.fidelityPoints ?? 0,
      isActive: data.isActive ?? true,
    });
  }

  async update(id: string, tenantId: string, data: UpdateServiceInput): Promise<CatalogItem> {
    await this.getById(id, tenantId); // garante existência + escopo de tenant

    if (data.name) {
      await this.assertNameAvailable(tenantId, data.name, id);
    }

    const patch: UpdateServiceData = {};
    if (data.name !== undefined) patch.name = data.name;
    if (data.description !== undefined) patch.description = data.description;
    if (data.imageUrl !== undefined) patch.imageUrl = data.imageUrl;
    if (data.price !== undefined) patch.price = new Prisma.Decimal(data.price);
    if (data.duration !== undefined) patch.durationMinutes = data.duration;
    if (data.category !== undefined) patch.category = data.category.toUpperCase();
    if (data.fidelityPoints !== undefined) patch.fidelityPoints = data.fidelityPoints;
    if (data.isActive !== undefined) patch.isActive = data.isActive;

    return this.repo.update(id, patch);
  }

  /**
   * Remove um serviço. Se já foi usado em algum agendamento, faz soft-delete
   * (desativa) em vez de apagar, preservando relatórios. Retorna a estratégia
   * aplicada para o controller escolher o status HTTP.
   */
  async delete(id: string, tenantId: string): Promise<{ softDeleted: boolean }> {
    await this.getById(id, tenantId);

    const usageCount = await this.repo.countUsage(id, tenantId);
    if (usageCount > 0) {
      await this.repo.softDelete(id);
      return { softDeleted: true };
    }

    await this.repo.hardDelete(id);
    return { softDeleted: false };
  }

  /** Garante que não há outro serviço com o mesmo nome no tenant (409 se houver). */
  private async assertNameAvailable(tenantId: string, name: string, excludeId?: string): Promise<void> {
    const existing = await this.repo.findByName(tenantId, name, excludeId);
    if (existing) {
      throw new AppError('Já existe um serviço com este nome', 409);
    }
  }
}

/** Instância padrão (produção) — usada pelo controller/rotas sem mudança. */
export const serviceService = new ServiceService();
