import { FastifyReply, FastifyRequest } from 'fastify';
import { storageService } from '../../../shared/services/storage.service';
import { presignUploadSchema } from '../schemas/upload.schema';
import { AppError } from '../../../shared/errors/AppError';
import { requireTenantId } from '../../../shared/utils/require-tenant';

export class UploadController {
  /**
   * Gera uma URL assinada para o cliente subir uma imagem direto no storage.
   * Body: { folder, contentType }. Retorna { uploadUrl, publicUrl, key }.
   */
  async presign(req: FastifyRequest, reply: FastifyReply) {
    // Operação restrita ao tenant autenticado — garante a invariante de sessão
    // (a rota já exige authorize, mas isso torna a dependência explícita).
    requireTenantId(req);

    const parsed = presignUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError('Dados de upload inválidos.', 400);
    }

    const { folder, contentType } = parsed.data;

    try {
      const result = await storageService.createUploadUrl(folder, contentType);
      return reply.send(result);
    } catch (err) {
      throw new AppError(
        err instanceof Error ? err.message : 'Falha ao gerar URL de upload.',
        400,
      );
    }
  }
}

export const uploadController = new UploadController();
