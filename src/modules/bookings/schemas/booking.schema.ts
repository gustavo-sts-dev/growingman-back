import { z } from 'zod';

export const createBookingSchema = z.object({
  customerName: z.string().min(3),
  customerPhone: z.string().min(10), // You might want strict regex
  barberId: z.string(), // ObjectId
  serviceId: z.string(), // ObjectId
  date: z.string(), // YYYY-MM-DD or ISO accepted
  time: z.string().regex(/^\d{2}:\d{2}$/, 'Invalid time HH:MM'),
  notes: z.string().max(500).optional(),
});

export const updateBookingStatusSchema = z.object({
  status: z.enum(['pending', 'confirmed', 'completed', 'cancelled', 'no-show']),
  cancellationReason: z.string().optional() // Only relevant if status is cancelled
});

export const bookingFilterSchema = z.object({
  page: z.coerce.number().default(1),
  limit: z.coerce.number().default(20),
  barberId: z.string().optional(),
  status: z.enum(['pending', 'confirmed', 'completed', 'cancelled', 'no-show']).optional(),
  date: z.string().optional(), // YYYY-MM-DD
  search: z.string().optional(),
  createdAtStart: z.string().optional()
});

export const bookingIdParamSchema = z.object({
  bookingId: z.string()
});
