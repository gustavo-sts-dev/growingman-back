import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'node:crypto';
import { env } from '../../config/env';

/**
 * Serviço de armazenamento de arquivos (imagens) em storage S3-compatível.
 *
 * Em desenvolvimento usa o MinIO subido pelo docker-compose. Em produção, basta
 * apontar as variáveis S3_* para o provedor real (AWS S3, Cloudflare R2, etc.).
 *
 * Estratégia de upload: **presigned URL**. O backend gera uma URL assinada e o
 * cliente faz o PUT do arquivo direto no storage — o arquivo não passa pelo
 * servidor da API (mais leve e escalável). O backend devolve também a URL pública
 * final, que é salva no banco (ex.: logo_url do tenant).
 */
export class StorageService {
  private client = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY,
      secretAccessKey: env.S3_SECRET_KEY,
    },
    // Necessário para MinIO e a maioria dos S3 self-hosted (path-style URLs).
    forcePathStyle: true,
  });

  private readonly bucket = env.S3_BUCKET;

  /** Tipos de imagem aceitos no upload. */
  private static readonly ALLOWED_TYPES = [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/svg+xml',
  ];

  private static readonly EXT: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
  };

  isAllowedType(contentType: string): boolean {
    return StorageService.ALLOWED_TYPES.includes(contentType);
  }

  /**
   * Gera uma chave única para o objeto, organizada por pasta lógica.
   * Ex.: gera "tenants/logo/uuid.png".
   */
  private buildKey(folder: string, contentType: string): string {
    const ext = StorageService.EXT[contentType] ?? 'bin';
    return `${folder}/${randomUUID()}.${ext}`;
  }

  /** Monta a URL pública final de um objeto (a salvar no banco). */
  publicUrl(key: string): string {
    return `${env.S3_PUBLIC_URL.replace(/\/$/, '')}/${this.bucket}/${key}`;
  }

  /**
   * Cria uma URL assinada para upload direto (PUT) pelo cliente.
   * @param folder pasta lógica (ex.: "tenants/logo", "services", "products")
   * @param contentType MIME type da imagem
   * @returns { uploadUrl, publicUrl, key } — uploadUrl para o PUT, publicUrl para salvar
   */
  async createUploadUrl(folder: string, contentType: string) {
    if (!this.isAllowedType(contentType)) {
      throw new Error('Tipo de arquivo não permitido. Use JPG, PNG, WEBP ou SVG.');
    }

    const key = this.buildKey(folder, contentType);

    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: contentType,
    });

    const uploadUrl = await getSignedUrl(this.client, command, { expiresIn: 60 * 5 });

    return {
      uploadUrl,
      publicUrl: this.publicUrl(key),
      key,
    };
  }

  /** Remove um objeto do bucket (ex.: ao trocar o logo, apaga o antigo). */
  async delete(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }
}

export const storageService = new StorageService();
