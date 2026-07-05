import { z } from 'zod';

/** Pastas lógicas permitidas para upload (evita o cliente escrever qualquer caminho). */
export const uploadFolderEnum = z.enum([
  'tenants/logo',
  'tenants/hero',
  'services',
  'products',
  'barbers',
]);

export const presignUploadSchema = z.object({
  folder: uploadFolderEnum,
  contentType: z.enum([
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/svg+xml',
  ]),
});

export type PresignUploadInput = z.infer<typeof presignUploadSchema>;
