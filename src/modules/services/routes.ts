import { FastifyInstance } from 'fastify';
import { serviceController } from './controllers/service.controller';
import { createServiceSchema, updateServiceSchema, serviceFilterSchema, serviceIdparamSchema } from './schemas/service.schema';

export async function serviceRoutes(app: FastifyInstance) {
  // Public Routes (for booking page)
  app.get('/', {
    schema: {
      tags: ['Services'],
      summary: 'List all services',
      querystring: serviceFilterSchema,
    },
  }, serviceController.getAll);

  app.get('/:serviceId', {
    schema: {
      tags: ['Services'],
      summary: 'Get service by ID',
      params: serviceIdparamSchema,
    },
  }, serviceController.getById);

  // Protected Routes (Admin only)
  app.post('/', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Services'],
      summary: 'Create a new service (Admin only)',
      body: createServiceSchema,
      security: [{ bearerAuth: [] }],
    },
  }, serviceController.create as any);

  app.put('/:serviceId', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Services'],
      summary: 'Update a service (Admin only)',
      params: serviceIdparamSchema,
      body: updateServiceSchema,
      security: [{ bearerAuth: [] }],
    },
  }, serviceController.update as any);

  app.delete('/:serviceId', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])],
    schema: {
      tags: ['Services'],
      summary: 'Delete a service (Admin only)',
      params: serviceIdparamSchema,
      security: [{ bearerAuth: [] }],
    },
  }, serviceController.delete as any);
}
