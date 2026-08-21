import { z } from 'zod';

export const openCashRegisterSchema = z.object({
  openingBalance: z.number().min(0, 'Saldo inicial não pode ser negativo').default(0),
  notes: z.string().max(500).optional(),
});

export const closeCashRegisterSchema = z.object({
  closingBalance: z.number().min(0, 'Saldo de fechamento não pode ser negativo'),
  notes: z.string().max(500).optional(),
});

export const transactionSchema = z
  .object({
    type: z.enum(['INCOME', 'EXPENSE', 'ADVANCE', 'COMMISSION_PAYMENT']),
    amount: z.number().positive('Valor deve ser maior que zero'),
    paymentMethod: z.enum(['CASH', 'PIX', 'CREDIT_CARD', 'DEBIT_CARD', 'OTHER']).default('CASH'),
    description: z.string().max(500).optional(),
    barberProfileId: z.string().uuid('ID de barbeiro inválido').optional(),
  })
  .refine(
    (data) => {
      // Vale e pagamento de comissão exigem barbeiro
      if (data.type === 'ADVANCE' || data.type === 'COMMISSION_PAYMENT') {
        return !!data.barberProfileId;
      }
      return true;
    },
    {
      message: 'Selecione o barbeiro para vales e pagamentos de comissão',
      path: ['barberProfileId'],
    }
  );

export type OpenCashRegisterInput = z.infer<typeof openCashRegisterSchema>;
export type CloseCashRegisterInput = z.infer<typeof closeCashRegisterSchema>;
export type TransactionInput = z.infer<typeof transactionSchema>;

/** Params de DELETE /finance/transactions/:transactionId — a coluna é @db.Uuid. */
export const transactionIdParamSchema = z.object({
  transactionId: z.string().uuid('Lançamento inválido'),
});
