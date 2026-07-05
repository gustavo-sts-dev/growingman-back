import { Prisma } from '@prisma/client';
import { prisma } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';
import type {
  CreateServiceInput,
  UpdateServiceInput,
  ServiceFilterInput,
} from '../schemas/service.schema';

/**
 * Regras de negócio do catálogo de SERVIÇOS.
 *
 * Importante (integridade financeira / LGPD):
 * - Um serviço com histórico de vendas (booking_items) NÃO pode ser deletado
 *   fisicamente (o schema usa onDelete: Restrict). Por isso o delete faz
 *   soft-delete (is_active = false) quando há histórico, preservando relatórios.
 */
export class ServiceService {
  async getAll(tenantId: string, filters: ServiceFilterInput = {}) {
    const where: Prisma.CatalogItemWhereInput = {
      tenant_id: tenantId,
      type: 'SERVICE',
    };

    if (filters.isActive !== undefined) {
      where.is_active = filters.isActive;
    }

    if (filters.category) {
      where.category = filters.category.toUpperCase();
    }

    if (filters.name) {
      where.name = { contains: filters.name, mode: 'insensitive' };
    }

    return prisma.catalogItem.findMany({
      where,
      orderBy: [{ is_active: 'desc' }, { name: 'asc' }],
    });
  }

  async getById(id: string, tenantId: string) {
    const service = await prisma.catalogItem.findFirst({
      where: { id, tenant_id: tenantId, type: 'SERVICE' },
    });

    if (!service) throw new AppError('Serviço não encontrado', 404);
    return service;
  }

  async create(tenantId: string, data: CreateServiceInput) {
    await this.assertNameAvailable(tenantId, data.name);

    return prisma.catalogItem.create({
      data: {
        tenant_id: tenantId,
        type: 'SERVICE',
        name: data.name,
        description: data.description ?? null,
        base_price: new Prisma.Decimal(data.price),
        duration_minutes: data.duration,
        category: (data.category ?? 'outros').toUpperCase(),
        fidelity_points_earned: data.fidelityPoints ?? 0,
        is_active: data.isActive ?? true,
      },
    });
  }

  async update(id: string, tenantId: string, data: UpdateServiceInput) {
    await this.getById(id, tenantId); // garante existência + tenant scope

    if (data.name) {
      await this.assertNameAvailable(tenantId, data.name, id);
    }

    const updateData: Prisma.CatalogItemUpdateInput = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.description !== undefined) updateData.description = data.description;
    if (data.price !== undefined) updateData.base_price = new Prisma.Decimal(data.price);
    if (data.duration !== undefined) updateData.duration_minutes = data.duration;
    if (data.category !== undefined) updateData.category = data.category.toUpperCase();
    if (data.fidelityPoints !== undefined) updateData.fidelity_points_earned = data.fidelityPoints;
    if (data.isActive !== undefined) updateData.is_active = data.isActive;

    return prisma.catalogItem.update({
      where: { id },
      data: updateData,
    });
  }

  /**
   * Remove um serviço. Se ele já foi usado em algum agendamento, faz soft-delete
   * (desativa) para não quebrar relatórios financeiros/auditoria.
   * Retorna a estratégia aplicada para o controller decidir o status HTTP.
   */
  async delete(id: string, tenantId: string): Promise<{ softDeleted: boolean }> {
    await this.getById(id, tenantId);

    const usageCount = await prisma.bookingItem.count({
      where: { catalog_item_id: id, tenant_id: tenantId },
    });

    if (usageCount > 0) {
      await prisma.catalogItem.update({
        where: { id },
        data: { is_active: false },
      });
      return { softDeleted: true };
    }

    await prisma.catalogItem.delete({ where: { id } });
    return { softDeleted: false };
  }

  private async assertNameAvailable(tenantId: string, name: string, excludeId?: string) {
    const existing = await prisma.catalogItem.findFirst({
      where: {
        name,
        tenant_id: tenantId,
        type: 'SERVICE',
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true },
    });

    if (existing) {
      throw new AppError('Já existe um serviço com este nome', 409);
    }
  }
}

export const serviceService = new ServiceService();
