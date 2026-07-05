import { FastifyReply, FastifyRequest } from 'fastify';
import { posService } from '../services/pos.service';
import z from 'zod';

export class PosController {
  async processSale(req: FastifyRequest, reply: FastifyReply) {
    const schema = z.object({
      items: z.array(z.object({
        catalog_item_id: z.string().uuid(),
        quantity: z.number().int().min(1)
      })),
      paymentMethod: z.string(),
      notes: z.string().optional()
    });
    
    const { items, paymentMethod, notes } = schema.parse(req.body);
    const result = await posService.processSale(items, paymentMethod, notes);
    return reply.send(result);
  }

  async getInventory(req: FastifyRequest, reply: FastifyReply) {
    const data = await posService.getInventory();
    return reply.send(data);
  }

  async createProduct(req: FastifyRequest, reply: FastifyReply) {
    const schema = z.object({
      name: z.string({ message: 'Nome é obrigatório' }).trim().min(2, 'Nome deve ter ao menos 2 caracteres').max(255),
      price: z.number({ message: 'Preço é obrigatório' }).min(0, 'Preço não pode ser negativo'),
      stockQuantity: z.number().int().min(0, 'Estoque não pode ser negativo').default(0),
    });

    const data = schema.parse(req.body);
    const product = await posService.createProduct(data);
    return reply.status(201).send({ product });
  }

  async addStock(req: FastifyRequest, reply: FastifyReply) {
    const schema = z.object({
      catalogItemId: z.string().uuid(),
      quantityToAdd: z.number().int().min(1)
    });
    
    const { catalogItemId, quantityToAdd } = schema.parse(req.body);
    const product = await posService.addStock(catalogItemId, quantityToAdd);
    return reply.send({ product });
  }
}

export const posController = new PosController();
