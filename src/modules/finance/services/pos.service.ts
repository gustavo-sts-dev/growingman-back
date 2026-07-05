import { Prisma } from '@prisma/client';
import { prisma, tenantStorage } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';
import { financeService } from './finance.service';

export class PosService {
  /**
   * Processa uma venda no balcão (PDV)
   * Itens: Array de { catalog_item_id, quantity }
   */
  async processSale(items: { catalog_item_id: string, quantity: number }[], paymentMethod: string, notes?: string) {
    const store = tenantStorage.getStore();
    if (!store?.tenantId) throw new AppError('Tenant não identificado', 500);

    const register = await financeService.getCurrentCashRegister(store.tenantId);
    if (!register) throw new AppError('O caixa precisa estar aberto para realizar vendas no balcão.', 400);

    let totalAmount = 0;

    await prisma.$transaction(async (tx) => {
      for (const item of items) {
        // 1. Busca o produto
        const product = await tx.catalogItem.findUnique({
          where: { id: item.catalog_item_id }
        });

        if (!product || product.type !== 'PRODUCT') {
          throw new AppError(`Item ${item.catalog_item_id} não é um produto válido.`, 400);
        }

        if (product.stock_quantity < item.quantity) {
          throw new AppError(`Estoque insuficiente para o produto ${product.name}. Disponível: ${product.stock_quantity}`, 400);
        }

        // 2. Subtrai o estoque
        await tx.catalogItem.update({
          where: { id: product.id },
          data: { stock_quantity: { decrement: item.quantity } }
        });

        totalAmount += Number(product.base_price) * item.quantity;
      }

      // 3. Registra a transação no caixa
      await tx.transaction.create({
        data: {
          tenant_id: store.tenantId,
          cash_register_id: register.id,
          type: 'INCOME',
          amount: totalAmount,
          payment_method: paymentMethod as any,
          description: `Venda PDV Balcão - ${items.length} itens. ${notes || ''}`
        }
      });
    });

    return { success: true, totalAmount, message: 'Venda concluída com sucesso!' };
  }

  /**
   * Retorna os produtos e alertas de estoque baixo
   */
  async getInventory() {
    const store = tenantStorage.getStore();
    if (!store?.tenantId) throw new AppError('Tenant não identificado', 500);

    const products = await prisma.catalogItem.findMany({
      where: { tenant_id: store.tenantId, type: 'PRODUCT', is_active: true },
      orderBy: { name: 'asc' }
    });

    const lowStockAlerts = products.filter(p => p.stock_quantity <= 5);

    return { products, lowStockAlerts };
  }

  /**
   * Cria um PRODUTO físico (type = PRODUCT) para o estoque/PDV.
   *
   * Produtos não são serviços: não têm duração nem categoria de corte, mas
   * possuem estoque. Por isso têm rota própria — não reusar /services, cujo
   * schema exige duração mínima e força type = SERVICE.
   */
  async createProduct(data: { name: string; price: number; stockQuantity: number }) {
    const store = tenantStorage.getStore();
    if (!store?.tenantId) throw new AppError('Tenant não identificado', 500);

    const existing = await prisma.catalogItem.findFirst({
      where: { tenant_id: store.tenantId, type: 'PRODUCT', name: data.name },
      select: { id: true },
    });
    if (existing) throw new AppError('Já existe um produto com este nome', 409);

    return prisma.catalogItem.create({
      data: {
        tenant_id: store.tenantId,
        type: 'PRODUCT',
        name: data.name,
        base_price: new Prisma.Decimal(data.price),
        stock_quantity: data.stockQuantity,
        duration_minutes: 0,
        category: 'OUTROS',
        is_active: true,
      },
    });
  }

  /**
   * Adiciona saldo no estoque de um produto
   */
  async addStock(catalogItemId: string, quantityToAdd: number) {
    const store = tenantStorage.getStore();
    if (!store?.tenantId) throw new AppError('Tenant não identificado', 500);

    return await prisma.catalogItem.update({
      where: { id: catalogItemId },
      data: { stock_quantity: { increment: quantityToAdd } }
    });
  }
}

export const posService = new PosService();
