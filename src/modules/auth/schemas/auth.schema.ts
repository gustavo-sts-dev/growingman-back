import { z } from 'zod';

/**
 * Teto de senha.
 *
 * SEC: toda rota de senha é pública e roda bcrypt, que é caro de propósito.
 * Sem teto, o corpo da requisição inteiro vira trabalho de CPU do servidor —
 * DoS barato. Não muda nada na prática para quem usa: o bcrypt só considera os
 * primeiros 72 bytes da senha de qualquer jeito.
 */
const MAX_SENHA = 128;

/** Telefone: a coluna User.phone é VarChar(20). */
const MAX_TELEFONE = 20;

/** Nomes e e-mails: as colunas são VarChar(255). */
const MAX_NOME = 255;

// ── Login ────────────────────────────────────────────────────────────────────
export const loginSchema = z.object({
  // SEC: normaliza e-mail para evitar duplicatas case-sensitive no banco.
  email: z.string().trim().toLowerCase().email().max(MAX_NOME),
  password: z.string().min(1, 'Senha é obrigatória').max(MAX_SENHA),
});

export const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1),
});

export const loginResponseSchema = z.object({
  user: z.object({
    id: z.string(),
    name: z.string(),
    email: z.string().nullable().optional(),
    role: z.string(),
    tenantId: z.string().optional(),
  }),
});

export const refreshResponseSchema = z.object({
  message: z.string(),
});

// ── Registro ─────────────────────────────────────────────────────────────────
export const registerSchema = z.object({
  fullName: z.string().trim().min(3, 'Nome deve ter pelo menos 3 caracteres').max(MAX_NOME),
  email: z.string().trim().toLowerCase().email().max(MAX_NOME),
  phone: z.string().min(10).max(MAX_TELEFONE),
  // Senhas novas exigem comprimento suficiente contra ataques de força bruta.
  password: z
    .string()
    .min(12, 'Senha deve ter pelo menos 12 caracteres')
    .max(MAX_SENHA),
  // Array com teto: sem isso cabiam milhares de especialidades num corpo só.
  specialties: z.array(z.string().max(60)).max(20).optional(),
  commissionPercentage: z.number().min(0).max(100).optional(),
});

// ── Troca de Senha ───────────────────────────────────────────────────────────
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Senha atual é obrigatória').max(MAX_SENHA),
  newPassword: z
    .string()
    .min(12, 'Nova senha deve ter pelo menos 12 caracteres')
    .max(MAX_SENHA),
});

export const checkAdminExistsResponseSchema = z.object({
  exists: z.boolean(),
});

// ── Esqueceu a Senha ─────────────────────────────────────────────────────────
export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(MAX_NOME),
});

export const resetPasswordSchema = z.object({
  // O token é gerado por nós e tem tamanho conhecido; o teto evita gastar
  // trabalho comparando string arbitrária vinda de fora.
  token: z.string().min(1).max(512),
  newPassword: z
    .string()
    .min(12, 'Nova senha deve ter pelo menos 12 caracteres')
    .max(MAX_SENHA),
});

// ── Login por PIN (Cliente) ──────────────────────────────────────────────────
export const requestPinSchema = z.object({
  phone: z.string().min(10).max(MAX_TELEFONE),
  tenantId: z.string().uuid(),
});

export const verifyPinSchema = z.object({
  phone: z.string().min(10).max(MAX_TELEFONE),
  pin: z.string().length(4),
  tenantId: z.string().uuid(),
  // Cria o cliente no primeiro acesso — é escrita em User.name (VarChar 255)
  // por rota pública, então precisa de teto como qualquer outra entrada.
  name: z.string().trim().max(MAX_NOME).optional(),
});

// ── Types Inferidos ──────────────────────────────────────────────────────────
export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type RequestPinInput = z.infer<typeof requestPinSchema>;
export type VerifyPinInput = z.infer<typeof verifyPinSchema>;
