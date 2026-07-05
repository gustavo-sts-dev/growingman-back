import { FastifyReply, FastifyRequest } from 'fastify';
import { posService } from '../services/pos.service';
import {
  processSaleSchema,
  createProductSchema,
  addStockSchema,
} from '../schemas/pos.schema';

export class PosController {
  async processSale(req: FastifyRequest, reply: FastifyReply) {
    const { items, paymentMethod, notes } = processSaleSchema.parse(req.body);
    const result = await posService.processSale(items, paymentMethod, notes);
    return reply.send(result);
  }

  async getInventory(req: FastifyRequest, reply: FastifyReply) {
    const data = await posService.getInventory();
    return reply.send(data);
  }

  async createProduct(req: FastifyRequest, reply: FastifyReply) {
    const data = createProductSchema.parse(req.body);
    const product = await posService.createProduct(data);
    return reply.status(201).send({ product });
  }

  async addStock(req: FastifyRequest, reply: FastifyReply) {
    const { catalogItemId, quantityToAdd } = addStockSchema.parse(req.body);
    const product = await posService.addStock(catalogItemId, quantityToAdd);
    return reply.send({ product });
  }
}

export const posController = new PosController();
