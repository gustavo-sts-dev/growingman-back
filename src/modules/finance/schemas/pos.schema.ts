import { z } from 'zod';

/**
 * Schemas de validação do PDV (Point of Sale / balcão).
 * Extraídos do controller para consistência com os demais módulos (schemas
 * ficam em `schemas/`, não inline nos handlers).
 */

// Venda no balcão: lista de itens + forma de pagamento.
export const processSaleSchema = z.object({
  items: z
    .array(
      z.object({
        catalog_item_id: z.string().uuid(),
        // Teto por item: a quantidade entra no cálculo de estoque e no total da
        // venda. Sem limite, um número absurdo zera/estoura o estoque e gera uma
        // transação financeira sem pé nem cabeça.
        quantity: z.number().int().min(1).max(1000),
      }),
    )
    .min(1, 'A venda precisa conter ao menos um item.')
    // Uma venda de balcão tem dezenas de itens, não milhares. O teto evita que
    // uma requisição só vire uma transação gigante no banco.
    .max(200, 'Venda com itens demais.'),
  // Mantido como string livre (não enum) para não recusar métodos hoje aceitos;
  // a normalização/validação final do método ocorre no banco (enum Prisma).
  paymentMethod: z.string().max(50),
  notes: z.string().max(500).optional(),
});

// Criação de um produto físico para o estoque/PDV.
export const createProductSchema = z.object({
  name: z
    .string({ message: 'Nome é obrigatório' })
    .trim()
    .min(2, 'Nome deve ter ao menos 2 caracteres')
    .max(255),
  // Teto = o que a coluna base_price aceita (Decimal(10,2)); acima disso o
  // Postgres recusava e o erro subia como 500.
  price: z
    .number({ message: 'Preço é obrigatório' })
    .min(0, 'Preço não pode ser negativo')
    .max(99999999.99, 'Preço acima do permitido'),
  stockQuantity: z.number().int().min(0, 'Estoque não pode ser negativo').max(1000000).default(0),
});

// Reposição de estoque de um produto existente.
export const addStockSchema = z.object({
  catalogItemId: z.string().uuid(),
  quantityToAdd: z.number().int().min(1).max(100000),
});

export type ProcessSaleInput = z.infer<typeof processSaleSchema>;
export type CreateProductInput = z.infer<typeof createProductSchema>;
export type AddStockInput = z.infer<typeof addStockSchema>;
