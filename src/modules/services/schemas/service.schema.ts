import { z } from "zod";

const SERVICE_CATEGORIES = [
  "corte",
  "barba",
  "combo",
  "tratamento",
  "outros",
] as const;

export const serviceCategoryEnum = z.enum(SERVICE_CATEGORIES);

/**
 * Schema auxiliar para category que aceita qualquer case (ex.: "CORTE", "Corte",
 * "corte") e normaliza para lowercase antes de validar contra o enum.
 * Necessário porque o banco armazena em UPPERCASE e a UI pode enviar de volta.
 */
const categoryField = z.string().toLowerCase().pipe(serviceCategoryEnum);

export const createServiceSchema = z.object({
  name: z
    .string({ message: "Nome é obrigatório" })
    .trim()
    .min(3, "Nome deve ter ao menos 3 caracteres")
    .max(255),
  description: z.string().trim().max(1000).optional(),
  price: z
    .number({ message: "Preço é obrigatório" })
    .min(0, "Preço não pode ser negativo"),
  duration: z
    .number({ message: "Duração é obrigatória" })
    .int()
    .min(5, "Duração mínima de 5 minutos"),
  category: categoryField.default("outros"),
  fidelityPoints: z.number().int().min(0).optional(),
  imageUrl: z.string().url().nullable().optional(),
  growingman: z.string().optional(),
  growingmanType: z.enum(["fontawesome", "emoji"]).default("emoji"),
  isActive: z.boolean().default(true),
});

export const updateServiceSchema = createServiceSchema.partial();

export const serviceIdparamSchema = z.object({
  serviceId: z.string().uuid("ID de serviço inválido"),
});

export const serviceFilterSchema = z.object({
  isActive: z.coerce.boolean().optional(),
  category: z.string().optional(),
  name: z.string().optional(),
  tenantId: z.string().optional(),
});

export type CreateServiceInput = z.infer<typeof createServiceSchema>;
export type UpdateServiceInput = z.infer<typeof updateServiceSchema>;
export type ServiceFilterInput = z.infer<typeof serviceFilterSchema>;
