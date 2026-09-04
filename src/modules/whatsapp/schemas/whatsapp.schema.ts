import { z } from 'zod';

/**
 * Início da conexão.
 *
 * `phone` opcional muda o MODO de pareamento: informado, a uazapi devolve um
 * código de 8 dígitos que o dono digita no WhatsApp dele; ausente, devolve QR
 * para escanear. O código é bem mais prático quando o painel está aberto no
 * próprio celular onde o WhatsApp roda — que é o caso comum numa barbearia,
 * onde não há um segundo aparelho para escanear a tela do primeiro.
 */
export const conectarSchema = z.object({
  phone: z
    .string()
    .trim()
    .regex(/^\d{10,15}$/, 'Telefone deve ter de 10 a 15 dígitos, com DDD (e DDI se houver)')
    .optional(),
});
