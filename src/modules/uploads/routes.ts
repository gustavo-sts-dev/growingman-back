import { FastifyInstance } from 'fastify';
import { uploadController } from './controllers/upload.controller';
import { presignUploadSchema } from './schemas/upload.schema';

export async function uploadRoutes(app: FastifyInstance) {
  app.post('/presign', {
    onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN', 'RECEPTIONIST'])],
    schema: {
      tags: ['Uploads'],
      summary: 'Gera URL assinada para upload de imagem no storage',
      body: presignUploadSchema,
      security: [{ bearerAuth: [] }],
    },
  }, uploadController.presign as any);
}
