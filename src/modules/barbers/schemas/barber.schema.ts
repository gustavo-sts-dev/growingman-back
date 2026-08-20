import { z } from 'zod';

const workDaySchema = z.object({
  start: z.string().nullable().optional(),
  end: z.string().nullable().optional(),
  isWorking: z.boolean().default(true),
});

export const createBarberSchema = z.object({
  fullName: z.string({ message: 'Nome completo é obrigatório' }).trim().min(3, 'Nome deve ter ao menos 3 caracteres').max(255),
  email: z.string({ message: 'E-mail é obrigatório' }).email('E-mail inválido'),
  phone: z.string().min(10, 'Telefone deve ter ao menos 10 dígitos').max(20),
  password: z.string().min(12, 'Senha deve ter ao menos 12 caracteres'),
  specialties: z.array(z.string()).optional(),
  avatarUrl: z.string().url().nullable().optional(),
  commissionPercentage: z.number().min(0, 'Comissão não pode ser negativa').max(100, 'Comissão não pode exceder 100%').optional(),
  workSchedule: z
    .object({
      monday: workDaySchema,
      tuesday: workDaySchema,
      wednesday: workDaySchema,
      thursday: workDaySchema,
      friday: workDaySchema,
      saturday: workDaySchema,
      sunday: workDaySchema,
    })
    .optional(),
});

export const updateBarberSchema = createBarberSchema
  .partial()
  .extend({
    isActive: z.boolean().optional(),
  });

export const barberIdParamSchema = z.object({
  barberId: z.string().uuid('ID de barbeiro inválido'),
});

export const barberFilterSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  search: z.string().optional(),
  isActive: z.coerce.boolean().optional(),
  tenantId: z.string().optional(),
});

export type CreateBarberInput = z.infer<typeof createBarberSchema>;
export type UpdateBarberInput = z.infer<typeof updateBarberSchema>;
export type BarberFilterInput = z.infer<typeof barberFilterSchema>;
