import { FastifyInstance } from 'fastify';
import { serviceController } from './controllers/service.controller';
import { createServiceSchema, updateServiceSchema, serviceFilterSchema, serviceIdparamSchema } from './schemas/service.schema';

export async function serviceRoutes(app: FastifyInstance) {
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

  app.post('/', {
    schema: {
      tags: ['Services'],
      summary: 'Create a new service',
      body: createServiceSchema,
    },
  }, serviceController.create);

  app.put('/:serviceId', {
    schema: {
      tags: ['Services'],
      summary: 'Update a service',
      params: serviceIdparamSchema,
      body: updateServiceSchema,
    },
  }, serviceController.update);

  app.delete('/:serviceId', {
    schema: {
      tags: ['Services'],
      summary: 'Delete a service',
      params: serviceIdparamSchema,
    },
  }, serviceController.delete);
}
