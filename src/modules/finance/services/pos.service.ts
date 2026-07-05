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

    if (items.length === 0) {
      throw new AppError('A venda precisa conter ao menos um item.', 400);
    }

    // PERF + SEC: busca TODOS os produtos de uma vez (um findMany com `in`) em vez
    // de um findUnique por item no loop (N+1). O filtro `tenant_id` + `type` é
    // EXPLÍCITO — garante que só produtos DESTE tenant entram na venda, sem
    // depender da injeção automática do tenant (que não se aplica a findUnique).
    const uniqueIds = [...new Set(items.map((i) => i.catalog_item_id))];
    const products = await prisma.catalogItem.findMany({
      where: {
        id: { in: uniqueIds },
        tenant_id: store.tenantId,
        type: 'PRODUCT',
      },
    });
    const productById = new Map(products.map((p) => [p.id, p]));

    // Valida existência/propriedade e estoque ANTES de abrir a transação.
    let totalAmount = 0;
    // Agrega quantidades por produto (o mesmo item pode vir repetido no payload).
    const qtyById = new Map<string, number>();
    for (const item of items) {
      if (item.quantity <= 0) {
        throw new AppError('Quantidade inválida na venda.', 400);
      }
      qtyById.set(item.catalog_item_id, (qtyById.get(item.catalog_item_id) ?? 0) + item.quantity);
    }

    for (const [id, qty] of qtyById) {
      const product = productById.get(id);
      if (!product) {
        throw new AppError(`Item ${id} não é um produto válido deste estabelecimento.`, 400);
      }
      if (product.stock_quantity < qty) {
        throw new AppError(`Estoque insuficiente para o produto ${product.name}. Disponível: ${product.stock_quantity}`, 400);
      }
      totalAmount += Number(product.base_price) * qty;
    }

    await prisma.$transaction(async (tx) => {
      // Decrementa o estoque de cada produto (quantidades já agregadas/validadas).
      for (const [id, qty] of qtyById) {
        await tx.catalogItem.update({
          where: { id },
          data: { stock_quantity: { decrement: qty } },
        });
      }

      // Registra a transação no caixa.
      await tx.transaction.create({
        data: {
          tenant_id: store.tenantId,
          cash_register_id: register.id,
          type: 'INCOME',
          amount: totalAmount,
          payment_method: paymentMethod as Prisma.TransactionCreateInput['payment_method'],
          description: `Venda PDV Balcão - ${items.length} itens. ${notes || ''}`,
        },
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
