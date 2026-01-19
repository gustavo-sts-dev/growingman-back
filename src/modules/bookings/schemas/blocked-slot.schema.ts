
import { z } from 'zod';

export const createBlockedSlotSchema = z.object({
  barberId: z.string(),
  date: z.string().datetime(), // ISO string
  startTime: z.string().regex(/^\d{2}:\d{2}$/, 'Invalid time HH:MM'),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, 'Invalid time HH:MM'),
  reason: z.enum(['lunch', 'break', 'meeting', 'personal', 'maintenance', 'other']),
  description: z.string().max(200).optional(),
  isRecurring: z.boolean().optional(),
  recurringDays: z.array(z.number().min(0).max(6)).optional()
});

export const blockedSlotFilterSchema = z.object({
  barberId: z.string().optional(),
  date: z.string().datetime().optional()
});

export const blockedSlotIdParamSchema = z.object({
  id: z.string()
});
