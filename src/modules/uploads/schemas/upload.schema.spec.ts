import { describe, expect, it } from 'vitest';
import { presignUploadSchema } from './upload.schema';

describe('presignUploadSchema', () => {
  it('aceita apenas formatos raster permitidos', () => {
    expect(
      presignUploadSchema.parse({ folder: 'tenants/logo', contentType: 'image/png' }),
    ).toEqual({ folder: 'tenants/logo', contentType: 'image/png' });

    expect(() =>
      presignUploadSchema.parse({
        folder: 'tenants/logo',
        contentType: 'image/svg+xml',
      }),
    ).toThrow();
  });
});
