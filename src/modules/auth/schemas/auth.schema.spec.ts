import { describe, expect, it } from 'vitest';
import {
  changePasswordSchema,
  loginSchema,
  resetPasswordSchema,
  registerSchema,
  requestPinSchema,
  verifyPinSchema,
} from './auth.schema';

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

// ─────────────────────────────────────────────────────────────────────────────
// SEC: rotas de senha são públicas e rodam bcrypt, que é caro de propósito. Sem
// teto no campo, o corpo inteiro da requisição vira trabalho de CPU do servidor.
// O teto não muda nada para quem usa: o bcrypt só olha os primeiros 72 bytes.
// ─────────────────────────────────────────────────────────────────────────────
describe('teto de senha — bcrypt não pode virar DoS', () => {
  const SENHA_LONGA = 'a'.repeat(129);

  it('login recusa senha absurda em vez de mandar para o bcrypt', () => {
    expect(loginSchema.safeParse({ email: 'a@b.com', password: SENHA_LONGA }).success).toBe(false);
  });

  it('troca de senha recusa nos dois campos', () => {
    expect(
      changePasswordSchema.safeParse({ currentPassword: SENHA_LONGA, newPassword: 'senha-boa-123' })
        .success,
    ).toBe(false);
    expect(
      changePasswordSchema.safeParse({ currentPassword: 'ok', newPassword: SENHA_LONGA }).success,
    ).toBe(false);
  });

  it('reset de senha recusa senha absurda e token gigante', () => {
    expect(
      resetPasswordSchema.safeParse({ token: 'tok', newPassword: SENHA_LONGA }).success,
    ).toBe(false);
    expect(
      resetPasswordSchema.safeParse({ token: 'a'.repeat(513), newPassword: 'senha-boa-123' })
        .success,
    ).toBe(false);
  });

  it('senha de 128 ainda passa — o limite não aperta quem usa senha forte', () => {
    expect(
      loginSchema.safeParse({ email: 'a@b.com', password: 'a'.repeat(128) }).success,
    ).toBe(true);
  });
});

describe('registro e login por PIN — limites das colunas', () => {
  const registro = {
    fullName: 'Gustavo Silva',
    email: 'gustavo@teste.com',
    phone: '11987654321',
    password: 'senha-bem-segura-123',
  };

  it('aceita um registro legítimo', () => {
    expect(registerSchema.safeParse(registro).success).toBe(true);
  });

  it('recusa telefone acima de VarChar(20)', () => {
    expect(registerSchema.safeParse({ ...registro, phone: '1'.repeat(21) }).success).toBe(false);
  });

  it('recusa lista de especialidades sem fim', () => {
    // Sem teto cabiam milhares de itens num corpo só.
    expect(
      registerSchema.safeParse({ ...registro, specialties: Array(21).fill('corte') }).success,
    ).toBe(false);
    expect(
      registerSchema.safeParse({ ...registro, specialties: ['a'.repeat(61)] }).success,
    ).toBe(false);
  });

  it('descarta campos extras — ninguém escolhe o próprio papel no registro', () => {
    const parsed = registerSchema.parse({ ...registro, role: 'SUPERADMIN', tenantId: 'outro' });
    expect(parsed).not.toHaveProperty('role');
    expect(parsed).not.toHaveProperty('tenantId');
  });

  it('PIN exige tenant em uuid e telefone dentro da coluna', () => {
    const base = { phone: '11987654321', tenantId: '11111111-1111-4111-8111-111111111111' };
    expect(requestPinSchema.safeParse(base).success).toBe(true);
    expect(requestPinSchema.safeParse({ ...base, tenantId: 'qualquer' }).success).toBe(false);
    expect(requestPinSchema.safeParse({ ...base, phone: '1'.repeat(21) }).success).toBe(false);
  });

  it('nome no primeiro acesso respeita VarChar(255) — é escrita por rota pública', () => {
    const base = {
      phone: '11987654321',
      pin: '1234',
      tenantId: '11111111-1111-4111-8111-111111111111',
    };
    expect(verifyPinSchema.safeParse({ ...base, name: 'Gustavo' }).success).toBe(true);
    expect(verifyPinSchema.safeParse({ ...base, name: 'a'.repeat(256) }).success).toBe(false);
  });
});
