import { FastifyReply, FastifyRequest } from 'fastify';
import { financeService } from '../services/finance.service';
import { openCashRegisterSchema, closeCashRegisterSchema, transactionSchema } from '../schemas/finance.schema';
import { z } from 'zod';
import { AppError } from '../../../shared/errors/AppError';

export class FinanceController {
  async getDashboard(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = (req.user as any)?.tenantId;
    if (!tenantId) throw new AppError('Unauthorized', 401);

    const metrics = await financeService.getDashboardMetrics(tenantId);
    return reply.send(metrics);
  }

  async getCashRegister(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = (req.user as any)?.tenantId;
    if (!tenantId) throw new AppError('Unauthorized', 401);

    const current = await financeService.getCurrentCashRegister(tenantId);
    return reply.send({ current });
  }

  async openCashRegister(req: FastifyRequest<{ Body: z.infer<typeof openCashRegisterSchema> }>, reply: FastifyReply) {
    const tenantId = (req.user as any)?.tenantId;
    if (!tenantId) throw new AppError('Unauthorized', 401);

    const result = await financeService.openCashRegister(tenantId, req.body);
    return reply.code(201).send(result);
  }

  async closeCashRegister(req: FastifyRequest<{ Body: z.infer<typeof closeCashRegisterSchema> }>, reply: FastifyReply) {
    const tenantId = (req.user as any)?.tenantId;
    if (!tenantId) throw new AppError('Unauthorized', 401);

    const result = await financeService.closeCashRegister(tenantId, req.body);
    return reply.send(result);
  }

  async createTransaction(req: FastifyRequest<{ Body: z.infer<typeof transactionSchema> }>, reply: FastifyReply) {
    const tenantId = (req.user as any)?.tenantId;
    if (!tenantId) throw new AppError('Unauthorized', 401);

    const result = await financeService.createTransaction(tenantId, req.body);
    return reply.code(201).send(result);
  }

  async getTransactions(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = (req.user as any)?.tenantId;
    if (!tenantId) throw new AppError('Unauthorized', 401);

    const transactions = await financeService.getRecentTransactions(tenantId);
    return reply.send(transactions);
  }

  async getCommissions(req: FastifyRequest, reply: FastifyReply) {
    const tenantId = (req.user as any)?.tenantId;
    if (!tenantId) throw new AppError('Unauthorized', 401);

    const balances = await financeService.getBarberBalances(tenantId);
    return reply.send(balances);
  }
}

export const financeController = new FinanceController();
