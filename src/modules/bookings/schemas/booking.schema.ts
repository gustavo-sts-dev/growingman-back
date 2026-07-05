import { z } from 'zod';

export const createBookingSchema = z.object({
  customerName: z.string().min(3),
  customerPhone: z.string().min(10),
  barberId: z.string(),
  serviceId: z.string(),
  date: z.string(),
  time: z.string().regex(/^\d{2}:\d{2}$/, 'Invalid time HH:MM'),
  notes: z.string().max(500).optional(),
  payNow: z.boolean().optional(),
  customerCpf: z.string().optional().refine(val => !val || val.replace(/\D/g, '').length === 11, 'CPF inválido'),
});

export const updateBookingStatusSchema = z.object({
  status: z.enum(['pending', 'confirmed', 'completed', 'cancelled', 'no-show']),
  cancellationReason: z.string().optional()
});

export const bookingFilterSchema = z.object({
  page: z.coerce.number().default(1),
  limit: z.coerce.number().default(20),
  barberId: z.string().optional(),
  status: z.enum(['pending', 'confirmed', 'completed', 'cancelled', 'no-show']).optional(),
  date: z.string().optional(),
  search: z.string().optional(),
  createdAtStart: z.string().optional()
});

export const bookingIdParamSchema = z.object({
  bookingId: z.string()
});

export const availabilityQuerySchema = z.object({
  barberId: z.string(),
  date: z.string(),
  serviceId: z.string()
});
