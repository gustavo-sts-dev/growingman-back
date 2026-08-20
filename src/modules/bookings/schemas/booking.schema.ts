import { z } from 'zod';

/**
 * Duas formas de identificar o cliente:
 *  - `clientId` — o painel escolhe alguém JÁ CADASTRADO na lista.
 *  - `customerName` + `customerPhone` — a página pública, onde o cliente se
 *    identifica pelo telefone (que é a identidade; ver findClientByPhone).
 *
 * Antes só existia o segundo caminho, e o painel contornava mandando nome/telefone
 * VAZIOS e o id enfiado em `notes` ("Cliente ID: ..."), o que o Zod barrava com
 * "Too small". `superRefine` exige um dos dois — sem afrouxar o mínimo de nenhum.
 */
export const createBookingSchema = z
  .object({
    // A página pública não tem sessão e manda o tenant no body. Precisa estar
    // declarado aqui: o Zod faz strip de chaves desconhecidas, então sem isso o
    // campo era descartado antes do controller e a rota caía em "Tenant ID é
    // obrigatório". No fluxo autenticado vem do JWT e o body pode omiti-lo.
    tenantId: z.string().optional(),
    clientId: z.string().optional(),
    customerName: z.string().min(3).optional(),
    customerPhone: z.string().min(10).optional(),
    barberId: z.string(),
    serviceId: z.string(),
    date: z.string(),
    time: z.string().regex(/^\d{2}:\d{2}$/, 'Invalid time HH:MM'),
    notes: z.string().max(500).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.clientId) return;

    if (!data.customerName || !data.customerPhone) {
      ctx.addIssue({
        code: 'custom',
        message: 'Informe o cliente (clientId) ou nome e telefone.',
        path: ['clientId'],
      });
    }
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

/**
 * Checkout manual: como o cliente pagou no balcão e o valor final do serviço.
 */
export const checkoutBodySchema = z.object({
  paymentMethod: z.enum(['CASH', 'PIX', 'CREDIT_CARD', 'DEBIT_CARD', 'OTHER']).optional(),
  amount: z.coerce.number().positive().max(100_000).optional(),
});

export const createPaymentRequestSchema = z.object({
  method: z.enum(['PIX', 'CREDIT_CARD']),
  amount: z.coerce.number().positive().max(100_000),
});

/** Lookup público do cliente pelo telefone (pré-preenche o nome no agendamento). */
export const clientLookupQuerySchema = z.object({
  tenantId: z.string(),
  phone: z.string().min(10),
});

export const availabilityQuerySchema = z.object({
  barberId: z.string(),
  date: z.string(),
  serviceId: z.string()
});
