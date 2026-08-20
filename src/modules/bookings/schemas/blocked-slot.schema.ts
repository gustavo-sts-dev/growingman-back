
import { z } from 'zod';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário inválido. Use HH:mm.');
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida. Use YYYY-MM-DD.');

export const createBlockedSlotSchema = z.object({
  // Identificador público do barbeiro (User.id), igual ao restante da agenda.
  barberId: z.string().uuid('Barbeiro inválido'),
  date: dateOnly,
  startTime: hhmm,
  endTime: hhmm,
  reason: z.enum(['lunch', 'break', 'meeting', 'personal', 'maintenance', 'other']),
  description: z.string().trim().max(200).optional(),
  isRecurring: z.boolean().default(false),
  recurringDays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
}).superRefine((data, ctx) => {
  if (data.startTime >= data.endTime) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['endTime'],
      message: 'O horário final deve ser depois do horário inicial.',
    });
  }
  if (data.isRecurring && data.recurringDays.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['recurringDays'],
      message: 'Selecione ao menos um dia para o bloqueio recorrente.',
    });
  }
});

export const blockedSlotFilterSchema = z.object({
  barberId: z.string().uuid('Barbeiro inválido'),
  date: dateOnly,
});

export const blockedSlotIdParamSchema = z.object({
  id: z.string().uuid('Bloqueio inválido')
});

export type CreateBlockedSlotInput = z.infer<typeof createBlockedSlotSchema>;
export type BlockedSlotFilterInput = z.infer<typeof blockedSlotFilterSchema>;
