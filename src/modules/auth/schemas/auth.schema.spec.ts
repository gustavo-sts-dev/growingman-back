import { describe, expect, it } from 'vitest';
import { changePasswordSchema, loginSchema, resetPasswordSchema } from './auth.schema';

describe('política de senhas', () => {
  it('mantém login compatível com senhas existentes', () => {
    expect(loginSchema.parse({ email: 'user@example.com', password: 'antiga' }).password).toBe(
      'antiga',
    );
  });

  it('exige 12 caracteres em senhas novas', () => {
    expect(() =>
      changePasswordSchema.parse({ currentPassword: 'antiga', newPassword: 'curta123' }),
    ).toThrow();
    expect(() =>
      resetPasswordSchema.parse({ token: 'token', newPassword: 'curta123' }),
    ).toThrow();

    expect(
      resetPasswordSchema.parse({ token: 'token', newPassword: 'senha-segura-123' })
        .newPassword,
    ).toBe('senha-segura-123');
  });
});
