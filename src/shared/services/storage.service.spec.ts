import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// O StorageService constrói clientes S3 no import; o mock evita rede e
// credenciais nos testes. Só `publicUrl` é exercitado aqui — ele é puro.
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: class {},
  PutObjectCommand: class {},
  DeleteObjectCommand: class {},
  GetObjectCommand: class {},
}));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: vi.fn() }));

import { env } from '../../config/env';
import { storageService } from './storage.service';

describe('storageService.publicUrl', () => {
  let original: string;

  beforeEach(() => {
    original = env.S3_PUBLIC_URL;
  });

  afterEach(() => {
    env.S3_PUBLIC_URL = original;
  });

  it('concatena apenas a key — o bucket não é repetido no caminho', () => {
    // Regressão: antes o bucket era inserido aqui, o que valia para o MinIO mas
    // gerava 404 no R2, cujo domínio público já aponta para a raiz do bucket.
    env.S3_PUBLIC_URL = 'https://cdn.growingman.com.br';
    expect(storageService.publicUrl('tenants/logo/abc.png')).toBe(
      'https://cdn.growingman.com.br/tenants/logo/abc.png',
    );
  });

  it('preserva o caminho do bucket quando ele faz parte da base (MinIO)', () => {
    env.S3_PUBLIC_URL = 'http://localhost:9000/icon-uploads';
    expect(storageService.publicUrl('tenants/logo/abc.png')).toBe(
      'http://localhost:9000/icon-uploads/tenants/logo/abc.png',
    );
  });

  it('não duplica a barra quando a base termina com "/"', () => {
    env.S3_PUBLIC_URL = 'https://cdn.growingman.com.br/';
    expect(storageService.publicUrl('services/x.webp')).toBe(
      'https://cdn.growingman.com.br/services/x.webp',
    );
  });
});
