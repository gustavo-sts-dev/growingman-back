import { z } from 'zod';

/**
 * Filtros da página de análise.
 *
 * Um único contrato para todos os gráficos: a tela envia sempre os mesmos
 * parâmetros e cada endpoint agrega o que lhe cabe. Dois schemas fariam a tela
 * ter que lembrar qual gráfico aceita qual filtro — e é assim que um gráfico
 * passa a mostrar um período diferente do vizinho.
 */

/** AAAA-MM-DD. A data chega como texto e é resolvida no fuso da barbearia. */
const ymd = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato AAAA-MM-DD');

/**
 * Teto da janela consultável.
 *
 * A rota é autenticada, mas um `from` de 2010 faria a barbearia varrer anos de
 * agendamento a cada abertura da tela. Dois anos cobrem comparação ano a ano,
 * que é o horizonte real de quem administra uma barbearia.
 */
export const MAX_RANGE_DAYS = 731;

export const analyticsQuerySchema = z
  .object({
    from: ymd,
    to: ymd,
    /**
     * `barberId` é o id do USUÁRIO do profissional, não o do perfil — é o que a
     * tela já tem em mãos vindo da lista de profissionais.
     */
    barberId: z.string().uuid().optional(),
    serviceId: z.string().uuid().optional(),
  })
  .superRefine((v, ctx) => {
    // Comparação lexicográfica é suficiente e correta para AAAA-MM-DD, e evita
    // construir Date só para validar.
    if (v.from > v.to) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['from'],
        message: 'A data inicial não pode ser depois da final.',
      });
      return;
    }

    const dias =
      (Date.parse(`${v.to}T00:00:00Z`) - Date.parse(`${v.from}T00:00:00Z`)) /
        86_400_000 +
      1;

    if (dias > MAX_RANGE_DAYS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['to'],
        message: `O período não pode passar de ${MAX_RANGE_DAYS} dias.`,
      });
    }
  });

export type AnalyticsQueryInput = z.infer<typeof analyticsQuerySchema>;
