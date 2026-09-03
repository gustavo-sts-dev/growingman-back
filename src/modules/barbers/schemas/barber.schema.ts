import { z } from 'zod';

/** Horário no formato 'HH:mm' (24h) — é o que a grade de horários sabe ler. */
const hhmm = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horário deve estar em HH:mm");

const workDaySchema = z.object({
  // Sem o formato validado, um valor qualquer entrava na grade de expediente e
  // só quebrava na hora de montar os horários disponíveis.
  start: hhmm.nullable().optional(),
  end: hhmm.nullable().optional(),
  isWorking: z.boolean().default(true),
});

export const createBarberSchema = z.object({
  fullName: z.string({ message: 'Nome completo é obrigatório' }).trim().min(3, 'Nome deve ter ao menos 3 caracteres').max(255),
  email: z.string({ message: 'E-mail é obrigatório' }).email('E-mail inválido').max(255),
  phone: z.string().min(10, 'Telefone deve ter ao menos 10 dígitos').max(20),
  // Teto de senha: o bcrypt trabalha proporcional ao que chega, e ele só usa os
  // primeiros 72 bytes de qualquer forma.
  password: z.string().min(12, 'Senha deve ter ao menos 12 caracteres').max(128),
  specialties: z.array(z.string().max(60)).max(20).optional(),
  avatarUrl: z.string().url().max(1024).nullable().optional(),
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
  search: z.string().max(100).optional(),
  isActive: z.coerce.boolean().optional(),
  // Rota PÚBLICA: sem sessão o tenantId vem daqui. É @db.Uuid.
  tenantId: z.string().uuid().optional(),
});

export type CreateBarberInput = z.infer<typeof createBarberSchema>;
export type UpdateBarberInput = z.infer<typeof updateBarberSchema>;
export type BarberFilterInput = z.infer<typeof barberFilterSchema>;

/**
 * Corpo do "eu também atendo". Só a comissão — nome, e-mail e senha já são os
 * da conta do dono, e reenviá-los aqui abriria caminho para alterá-los por uma
 * rota que não é a de perfil.
 */
export const selfBarberSchema = z.object({
  commissionPercentage: z
    .number()
    .min(0, 'Comissão não pode ser negativa')
    .max(100, 'Comissão não pode exceder 100%')
    .optional(),
});
