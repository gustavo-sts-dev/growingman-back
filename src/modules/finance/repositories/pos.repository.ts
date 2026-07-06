import { CatalogItem, Prisma } from '@prisma/client';
import { prisma } from '../../../shared/plugins/prisma';

export interface SaleLine {
  productId: string;
  quantity: number;
}

export interface RecordSaleParams {
  tenantId: string;
  cashRegisterId: string;
  lines: SaleLine[];
  totalAmount: number;
  paymentMethod: string;
  description: string;
}

export interface CreateProductParams {
  tenantId: string;
  name: string;
  price: number;
  stockQuantity: number;
}

/**
 * ABSTRAÇÃO de acesso a dados do PDV (DIP). A baixa de estoque + registro da
 * venda ocorrem atomicamente em `recordSale` ($transaction no repositório). O
 * serviço mantém as regras (tenant do contexto, estoque, agregação de itens).
 */
export interface IPosRepository {
  /** Produtos do tenant por ids (escopado a type='PRODUCT' — gate de propriedade). */
  findProductsByIds(tenantId: string, ids: string[]): Promise<CatalogItem[]>;
  /** Decrementa estoque de cada linha e cria a transação INCOME, atomicamente. */
  recordSale(params: RecordSaleParams): Promise<void>;
  findActiveProducts(tenantId: string): Promise<CatalogItem[]>;
  findProductByName(tenantId: string, name: string): Promise<{ id: string } | null>;
  createProduct(params: CreateProductParams): Promise<CatalogItem>;
  incrementStock(catalogItemId: string, quantity: number): Promise<CatalogItem>;
}

export class PrismaPosRepository implements IPosRepository {
  async findProductsByIds(tenantId: string, ids: string[]): Promise<CatalogItem[]> {
    return prisma.catalogItem.findMany({
      where: { id: { in: ids }, tenant_id: tenantId, type: 'PRODUCT' },
    });
  }

  async recordSale(params: RecordSaleParams): Promise<void> {
    await prisma.$transaction(async (tx) => {
      for (const line of params.lines) {
        await tx.catalogItem.update({
          where: { id: line.productId },
          data: { stock_quantity: { decrement: line.quantity } },
        });
      }
      await tx.transaction.create({
        data: {
          tenant_id: params.tenantId,
          cash_register_id: params.cashRegisterId,
          type: 'INCOME',
          amount: params.totalAmount,
          payment_method: params.paymentMethod as Prisma.TransactionCreateInput['payment_method'],
          description: params.description,
        },
      });
    });
  }

  async findActiveProducts(tenantId: string): Promise<CatalogItem[]> {
    return prisma.catalogItem.findMany({
      where: { tenant_id: tenantId, type: 'PRODUCT', is_active: true },
      orderBy: { name: 'asc' },
    });
  }

  async findProductByName(tenantId: string, name: string): Promise<{ id: string } | null> {
    return prisma.catalogItem.findFirst({
      where: { tenant_id: tenantId, type: 'PRODUCT', name },
      select: { id: true },
    });
  }

  async createProduct(params: CreateProductParams): Promise<CatalogItem> {
    return prisma.catalogItem.create({
      data: {
        tenant_id: params.tenantId,
        type: 'PRODUCT',
        name: params.name,
        base_price: new Prisma.Decimal(params.price),
        stock_quantity: params.stockQuantity,
        duration_minutes: 0,
        category: 'OUTROS',
        is_active: true,
      },
    });
  }

  async incrementStock(catalogItemId: string, quantity: number): Promise<CatalogItem> {
    return prisma.catalogItem.update({
      where: { id: catalogItemId },
      data: { stock_quantity: { increment: quantity } },
    });
  }
}

export const posRepository = new PrismaPosRepository();
