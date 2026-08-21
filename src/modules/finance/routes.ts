import { FastifyInstance } from 'fastify';
import { financeController } from './controllers/finance.controller';
import { posController } from './controllers/pos.controller';
import { openCashRegisterSchema, closeCashRegisterSchema, transactionSchema, transactionIdParamSchema } from './schemas/finance.schema';

export async function financeRoutes(app: FastifyInstance) {
  app.get('/dashboard', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Finance'],
      summary: 'Get dashboard financial metrics',
      security: [{ bearerAuth: [] }],
    },
  }, financeController.getDashboard as any);

  app.get('/cash-register', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Finance'],
      summary: 'Get current cash register status',
      security: [{ bearerAuth: [] }],
    },
  }, financeController.getCashRegister as any);

  app.post('/cash-register/open', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Finance'],
      summary: 'Open cash register',
      body: openCashRegisterSchema,
      security: [{ bearerAuth: [] }],
    },
  }, financeController.openCashRegister as any);

  app.post('/cash-register/close', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Finance'],
      summary: 'Close cash register',
      body: closeCashRegisterSchema,
      security: [{ bearerAuth: [] }],
    },
  }, financeController.closeCashRegister as any);

  app.post('/transactions', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Finance'],
      summary: 'Create a new financial transaction',
      body: transactionSchema,
      security: [{ bearerAuth: [] }],
    },
  }, financeController.createTransaction as any);

  app.get('/transactions', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Finance'],
      summary: 'Get recent transactions',
      security: [{ bearerAuth: [] }],
    },
  }, financeController.getTransactions as any);

  // Só TENANT_ADMIN: apagar lançamento mexe direto no caixa. As recusas
  // (caixa fechado, pagamento de comissão) estão no service.
  app.delete('/transactions/:transactionId', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Finance'],
      summary: 'Delete a financial transaction',
      params: transactionIdParamSchema,
      security: [{ bearerAuth: [] }],
    },
  }, financeController.deleteTransaction as any);

  app.get('/commissions', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Finance'],
      summary: 'Get barber commission balances',
      security: [{ bearerAuth: [] }],
    },
  }, financeController.getCommissions as any);

  // === POS & INVENTORY ROUTES ===
  app.post('/pos/sale', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'RECEPTIONIST'])],
    schema: {
      tags: ['POS'],
      summary: 'Process a POS sale',
      security: [{ bearerAuth: [] }],
    },
  }, posController.processSale as any);

  app.get('/pos/inventory', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'RECEPTIONIST'])],
    schema: {
      tags: ['POS'],
      summary: 'Get POS products and inventory alerts',
      security: [{ bearerAuth: [] }],
    },
  }, posController.getInventory as any);

  app.post('/pos/inventory/product', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['POS'],
      summary: 'Create a physical product for inventory/POS',
      security: [{ bearerAuth: [] }],
    },
  }, posController.createProduct as any);

  app.post('/pos/inventory/add', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['POS'],
      summary: 'Add stock to a product',
      security: [{ bearerAuth: [] }],
    },
  }, posController.addStock as any);
}
