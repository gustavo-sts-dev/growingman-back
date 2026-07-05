import { z } from 'zod';

// ── Login ────────────────────────────────────────────────────────────────────
export const loginSchema = z.object({
  // SEC: normaliza e-mail para evitar duplicatas case-sensitive no banco.
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1, 'Senha é obrigatória'),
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
  token: z.string().optional(),
  refreshToken: z.string().optional(),
});

export const refreshResponseSchema = z.object({
  message: z.string(),
});

// ── Registro ─────────────────────────────────────────────────────────────────
export const registerSchema = z.object({
  fullName: z.string().trim().min(3, 'Nome deve ter pelo menos 3 caracteres'),
  email: z.string().trim().toLowerCase().email(),
  phone: z.string().min(10),
  // SEC: senha mínima de 8 caracteres para segurança adequada.
  password: z
    .string()
    .min(8, 'Senha deve ter pelo menos 8 caracteres'),
  specialties: z.array(z.string()).optional(),
  commissionPercentage: z.number().min(0).max(100).optional(),
});

// ── Troca de Senha ───────────────────────────────────────────────────────────
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Senha atual é obrigatória'),
  newPassword: z
    .string()
    .min(8, 'Nova senha deve ter pelo menos 8 caracteres'),
});

export const checkAdminExistsResponseSchema = z.object({
  exists: z.boolean(),
});

// ── Esqueceu a Senha ─────────────────────────────────────────────────────────
export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1),
  newPassword: z
    .string()
    .min(8, 'Nova senha deve ter pelo menos 8 caracteres'),
});

// ── Login por PIN (Cliente) ──────────────────────────────────────────────────
export const requestPinSchema = z.object({
  phone: z.string().min(10),
  tenantId: z.string().uuid(),
});

export const verifyPinSchema = z.object({
  phone: z.string().min(10),
  pin: z.string().length(4),
  tenantId: z.string().uuid(),
  name: z.string().trim().optional(), // usado para criar o cliente no primeiro acesso
});

// ── Types Inferidos ──────────────────────────────────────────────────────────
export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type RequestPinInput = z.infer<typeof requestPinSchema>;
export type VerifyPinInput = z.infer<typeof verifyPinSchema>;
