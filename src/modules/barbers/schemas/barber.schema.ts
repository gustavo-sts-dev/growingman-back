import { z } from 'zod';

const workDaySchema = z.object({
  start: z.string().nullable().optional(),
  end: z.string().nullable().optional(),
  isWorking: z.boolean().default(true)
});

export const createBarberSchema = z.object({
  fullName: z.string().min(3),
  email: z.string().email(),
  phone: z.string().min(10), // Simplistic validation
  password: z.string().min(6),
  specialties: z.array(z.string()).optional(),
  commissionPercentage: z.number().min(0).max(100).optional(),
  workSchedule: z.object({
    monday: workDaySchema,
    tuesday: workDaySchema,
    wednesday: workDaySchema,
    thursday: workDaySchema,
    friday: workDaySchema,
    saturday: workDaySchema,
    sunday: workDaySchema
  }).optional()
});

export const updateBarberSchema = createBarberSchema.partial().extend({
  isActive: z.boolean().optional(),
  role: z.enum(['admin', 'barber']).optional()
});

export const barberIdParamSchema = z.object({
  barberId: z.string()
});

export const barberFilterSchema = z.object({
  page: z.coerce.number().default(1),
  limit: z.coerce.number().default(50),
  search: z.string().optional(),
  isActive: z.string().transform(val => val === 'true').optional()
});
