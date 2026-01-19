import { z } from 'zod';

export const createServiceSchema = z.object({
  name: z.string().min(3),
  description: z.string().optional(),
  price: z.number().min(0),
  duration: z.number().min(15),
  category: z.enum(['corte', 'barba', 'combo', 'tratamento', 'outros']).default('outros'),
  icon: z.string().optional(),
  iconType: z.enum(['fontawesome', 'emoji']).default('emoji'),
  isActive: z.boolean().default(true),
});

export const updateServiceSchema = createServiceSchema.partial();

export const serviceIdparamSchema = z.object({
  serviceId: z.string(), // We can add regex for ObjectId validation here if needed
});

export const serviceFilterSchema = z.object({
  isActive: z.coerce.boolean().optional(), // fastify-zod coerces strings active=true to boolean automatically if configured? Wait, I need to check coerce in route.
  category: z.string().optional(),
  name: z.string().optional(),
});
