import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1)
});

export const loginResponseSchema = z.object({
  user: z.object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    role: z.enum(['admin', 'barber']),
  }),
});

export const refreshResponseSchema = z.object({
  message: z.string()
});

export const registerSchema = z.object({
  fullName: z.string().min(3),
  email: z.string().email(),
  phone: z.string().min(10),
  password: z.string().min(6),
  specialties: z.array(z.string()).optional(),
  commissionPercentage: z.number().min(0).max(100).optional(),
  role: z.enum(['admin', 'barber']).optional() // Typically, role is not set by user during self-registration, only by admin. But let's allow it in schema for now and protect in service.
});

export const changePasswordSchema = z.object({
  currentPassword: z.string(),
  newPassword: z.string().min(6)
});

export const checkAdminExistsResponseSchema = z.object({
  exists: z.boolean()
});
