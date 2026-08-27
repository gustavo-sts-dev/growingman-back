import { z } from 'zod';

/**
 * Edição de cadastro do cliente.
 *
 * Os limites espelham as colunas (User.name VarChar(255), phone VarChar(20),
 * email VarChar(255)): validar aqui transforma em 400 o que desceria até o
 * Postgres e voltaria como 500.
 */
export const updateClientSchema = z.object({
  name: z.string().trim().min(2, 'Nome deve ter ao menos 2 caracteres').max(255),
  // `''` é aceito e significa "apagar" — o serviço converte para NULL. Quando
  // preenchido, exige tamanho de telefone de verdade, senão "1" viraria a
  // identidade de alguém.
  phone: z
    .string()
    .max(20)
    .refine((v) => v.trim() === '' || v.trim().length >= 10, {
      message: 'Telefone deve ter ao menos 10 dígitos',
    })
    .optional(),
  email: z
    .string()
    .max(255)
    .refine((v) => v.trim() === '' || z.string().email().safeParse(v.trim()).success, {
      message: 'E-mail inválido',
    })
    .optional(),
});

export const clientIdParamSchema = z.object({
  clientId: z.string().uuid('Cliente inválido'),
});
