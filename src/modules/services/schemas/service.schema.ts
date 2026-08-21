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
  // Teto = o que a coluna aceita (Decimal(10,2)). Acima disso o Postgres
  // recusava e o erro voltava como 500 em vez de 400.
  price: z
    .number({ message: "Preço é obrigatório" })
    .min(0, "Preço não pode ser negativo")
    .max(99999999.99, "Preço acima do permitido"),
  // Aqui o limite é funcional, não do banco: a duração gera a grade de horários
  // do barbeiro. Um valor absurdo vira trabalho inútil montando slots.
  duration: z
    .number({ message: "Duração é obrigatória" })
    .int()
    .min(5, "Duração mínima de 5 minutos")
    .max(600, "Duração máxima de 10 horas"),
  category: categoryField.default("outros"),
  fidelityPoints: z.number().int().min(0).max(100000).optional(),
  imageUrl: z.string().url().max(1024).nullable().optional(),
  growingman: z.string().max(60).optional(),
  growingmanType: z.enum(["fontawesome", "emoji"]).default("emoji"),
  isActive: z.boolean().default(true),
});

export const updateServiceSchema = createServiceSchema.partial();

export const serviceIdparamSchema = z.object({
  serviceId: z.string().uuid("ID de serviço inválido"),
});

export const serviceFilterSchema = z.object({
  isActive: z.coerce.boolean().optional(),
  category: z.string().max(50).optional(),
  name: z.string().max(255).optional(),
  // Rota PÚBLICA: o tenantId vem da query quando não há sessão. É @db.Uuid,
  // então string livre descia até o Postgres e voltava como 500.
  tenantId: z.string().uuid().optional(),
});

export type CreateServiceInput = z.infer<typeof createServiceSchema>;
export type UpdateServiceInput = z.infer<typeof updateServiceSchema>;
export type ServiceFilterInput = z.infer<typeof serviceFilterSchema>;
