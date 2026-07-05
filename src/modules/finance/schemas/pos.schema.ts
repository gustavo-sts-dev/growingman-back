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
        quantity: z.number().int().min(1),
      }),
    )
    .min(1, 'A venda precisa conter ao menos um item.'),
  // Mantido como string livre (não enum) para não recusar métodos hoje aceitos;
  // a normalização/validação final do método ocorre no banco (enum Prisma).
  paymentMethod: z.string(),
  notes: z.string().optional(),
});

// Criação de um produto físico para o estoque/PDV.
export const createProductSchema = z.object({
  name: z
    .string({ message: 'Nome é obrigatório' })
    .trim()
    .min(2, 'Nome deve ter ao menos 2 caracteres')
    .max(255),
  price: z.number({ message: 'Preço é obrigatório' }).min(0, 'Preço não pode ser negativo'),
  stockQuantity: z.number().int().min(0, 'Estoque não pode ser negativo').default(0),
});

// Reposição de estoque de um produto existente.
export const addStockSchema = z.object({
  catalogItemId: z.string().uuid(),
  quantityToAdd: z.number().int().min(1),
});

export type ProcessSaleInput = z.infer<typeof processSaleSchema>;
export type CreateProductInput = z.infer<typeof createProductSchema>;
export type AddStockInput = z.infer<typeof addStockSchema>;
