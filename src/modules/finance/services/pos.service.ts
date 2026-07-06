import { tenantStorage } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';
import { financeService, FinanceService } from './finance.service';
import { IPosRepository, posRepository, SaleLine } from '../repositories/pos.repository';

/**
 * Regra de negócio do PDV (balcão). SRP: resolve o tenant do contexto, valida
 * caixa aberto, agrega quantidades por produto, checa propriedade/estoque e
 * calcula o total. Depende de `IPosRepository` (DIP); a baixa de estoque + venda
 * são atômicas no repositório.
 */
export class PosService {
  constructor(
    private readonly repo: IPosRepository = posRepository,
    private readonly finance: FinanceService = financeService,
  ) {}

  /** tenantId do contexto (AsyncLocalStorage do preHandler). 500 se ausente. */
  private requireTenantId(): string {
    const store = tenantStorage.getStore();
    if (!store?.tenantId) throw new AppError('Tenant não identificado', 500);
    return store.tenantId;
  }

  async processSale(
    items: { catalog_item_id: string; quantity: number }[],
    paymentMethod: string,
    notes?: string,
  ) {
    const tenantId = this.requireTenantId();

    const register = await this.finance.getCurrentCashRegister(tenantId);
    if (!register) {
      throw new AppError('O caixa precisa estar aberto para realizar vendas no balcão.', 400);
    }
    if (items.length === 0) {
      throw new AppError('A venda precisa conter ao menos um item.', 400);
    }

    // Agrega quantidades por produto (o mesmo item pode vir repetido no payload).
    const qtyById = new Map<string, number>();
    for (const item of items) {
      if (item.quantity <= 0) throw new AppError('Quantidade inválida na venda.', 400);
      qtyById.set(item.catalog_item_id, (qtyById.get(item.catalog_item_id) ?? 0) + item.quantity);
    }

    // SEC + PERF: busca todos os produtos numa query, escopada ao tenant + type
    // (gate de propriedade explícito — sem N+1, sem produto de outro tenant).
    const products = await this.repo.findProductsByIds(tenantId, [...qtyById.keys()]);
    const productById = new Map(products.map((p) => [p.id, p]));

    // Valida propriedade + estoque e calcula o total ANTES de abrir a transação.
    let totalAmount = 0;
    const lines: SaleLine[] = [];
    for (const [id, qty] of qtyById) {
      const product = productById.get(id);
      if (!product) {
        throw new AppError(`Item ${id} não é um produto válido deste estabelecimento.`, 400);
      }
      if (product.stock_quantity < qty) {
        throw new AppError(
          `Estoque insuficiente para o produto ${product.name}. Disponível: ${product.stock_quantity}`,
          400,
        );
      }
      totalAmount += Number(product.base_price) * qty;
      lines.push({ productId: id, quantity: qty });
    }

    await this.repo.recordSale({
      tenantId,
      cashRegisterId: register.id,
      lines,
      totalAmount,
      paymentMethod,
      description: `Venda PDV Balcão - ${items.length} itens. ${notes || ''}`,
    });

    return { success: true, totalAmount, message: 'Venda concluída com sucesso!' };
  }

  async getInventory() {
    const tenantId = this.requireTenantId();
    const products = await this.repo.findActiveProducts(tenantId);
    const lowStockAlerts = products.filter((p) => p.stock_quantity <= 5);
    return { products, lowStockAlerts };
  }

  /**
   * Cria um PRODUTO físico (type = PRODUCT) para o estoque/PDV. Produtos não são
   * serviços (sem duração/categoria de corte, mas com estoque) — daí rota própria.
   */
  async createProduct(data: { name: string; price: number; stockQuantity: number }) {
    const tenantId = this.requireTenantId();

    if (await this.repo.findProductByName(tenantId, data.name)) {
      throw new AppError('Já existe um produto com este nome', 409);
    }

    return this.repo.createProduct({
      tenantId,
      name: data.name,
      price: data.price,
      stockQuantity: data.stockQuantity,
    });
  }

  async addStock(catalogItemId: string, quantityToAdd: number) {
    this.requireTenantId(); // garante contexto de tenant
    return this.repo.incrementStock(catalogItemId, quantityToAdd);
  }
}

export const posService = new PosService();
