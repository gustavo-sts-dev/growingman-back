import { FastifyInstance } from 'fastify';
import { settingController } from './controllers/setting.controller';
import { updateSettingSchema, settingKeyParamSchema } from './schemas/setting.schema';

export async function settingRoutes(app: FastifyInstance) {
  app.register(async (protectedRoutes) => {
    protectedRoutes.addHook('onRequest', app.authenticate);

    protectedRoutes.get('/', {
      schema: {
        tags: ['Settings'],
        summary: 'Get all system settings',
        security: [{ bearerAuth: [] }]
      }
    }, settingController.getAll);

    protectedRoutes.get('/:key', {
      schema: {
        tags: ['Settings'],
        summary: 'Get setting by key',
        params: settingKeyParamSchema,
        security: [{ bearerAuth: [] }]
      }
    }, settingController.getByKey);

    protectedRoutes.put('/', {
      onRequest: [app.authorize(['admin'])],
      schema: {
        tags: ['Settings'],
        summary: 'Update or create a setting (Admin only)',
        body: updateSettingSchema,
        security: [{ bearerAuth: [] }]
      }
    }, settingController.update);
  });
}
