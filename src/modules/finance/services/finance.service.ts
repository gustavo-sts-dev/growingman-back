import { Prisma } from '@prisma/client';
import { AppError } from '../../../shared/errors/AppError';
import { getBrazilianDayStart } from '../../../shared/utils/timezone';
import { IFinanceRepository, financeRepository } from '../repositories/finance.repository';
import { checkoutService } from '../../bookings/services/checkout.service';
import type { TransactionInput } from '../schemas/finance.schema';

/**
 * Regra de negócio FINANCEIRA. SRP: saldo do caixa, regra "CASH exige caixa
 * aberto", roteamento do pagamento de comissão, saldo devedor por barbeiro e
 * shaping das métricas. Depende de `IFinanceRepository` (DIP); a atomicidade do
 * pagamento de comissão vive no repositório.
 */
export class FinanceService {
  constructor(private readonly repo: IFinanceRepository = financeRepository) {}

  // === CASH REGISTER ===
  async getCurrentCashRegister(tenantId: string) {
    const register = await this.repo.findOpenRegister(tenantId);
    if (!register) return null;

    const transactions = await this.repo.findRegisterTransactions(register.id);
    let currentBalance = Number(register.opening_balance);
    for (const tx of transactions) {
      if (tx.type === 'INCOME') currentBalance += tx.amount;
      if (tx.type === 'EXPENSE') currentBalance -= tx.amount;
    }

    return { ...register, transactions, currentBalance };
  }

  async openCashRegister(tenantId: string, data: { openingBalance: number; notes?: string }) {
    if (await this.repo.findOpenRegister(tenantId)) {
      throw new AppError('There is already an open cash register for this tenant', 400);
    }
    return this.repo.openRegister({ tenantId, openingBalance: data.openingBalance, notes: data.notes });
  }

  async closeCashRegister(tenantId: string, data: { closingBalance: number; notes?: string }) {
    const current = await this.repo.findOpenRegister(tenantId);
    if (!current) throw new AppError('No open cash register found', 404);

    const notes = data.notes ? `${current.notes || ''}\nClosing Note: ${data.notes}`.trim() : current.notes;
    return this.repo.closeRegister(current.id, { closingBalance: data.closingBalance, notes });
  }

  // === TRANSACTIONS ===
  async createTransaction(tenantId: string, data: TransactionInput) {
    let cashRegisterId: string | undefined;

    // CASH exige caixa aberto.
    if (data.paymentMethod === 'CASH') {
      const current = await this.repo.findOpenRegister(tenantId);
      if (!current) {
        throw new AppError('Não é possível lançar transações em dinheiro com o caixa fechado', 400);
      }
      cashRegisterId = current.id;
    }

    // Vale / pagamento de comissão exigem barbeiro válido.
    if (data.type === 'ADVANCE' || data.type === 'COMMISSION_PAYMENT') {
      if (!data.barberProfileId) {
        throw new AppError('Barbeiro é obrigatório para vales e pagamentos de comissão', 400);
      }
      if (!(await this.repo.barberExists(data.barberProfileId, tenantId))) {
        throw new AppError('Barbeiro não encontrado', 404);
      }
    }

    const txData = {
      tenantId,
      type: data.type,
      amount: new Prisma.Decimal(data.amount),
      paymentMethod: data.paymentMethod,
      description: data.description ?? null,
      cashRegisterId,
      barberProfileId: data.barberProfileId ?? null,
    };

    // Pagamento de comissão quita o ledger UNPAID — atomicidade no repositório.
    if (data.type === 'COMMISSION_PAYMENT' && data.barberProfileId) {
      return this.repo.createCommissionPayment(txData);
    }

    return this.repo.createTransaction(txData);
  }

  /**
   * Remove um lançamento do caixa.
   *
   * Existe para o dono corrigir engano: valor errado, lançamento duplicado, ou
   * receita de atendimento que ficou órfã. Sem isso não havia nenhuma forma —
   * nem automática nem manual — de tirar um lançamento errado do caixa.
   *
   * Duas recusas, ambas porque apagar deixaria o sistema pior do que está:
   *
   * 1. CAIXA FECHADO. O fechamento gravou um `closing_balance` já conferido
   *    contra o dinheiro da gaveta. Apagar um lançamento depois faz o histórico
   *    deixar de bater com aquele saldo, e ninguém consegue mais auditar o dia.
   *    O caminho certo é um lançamento de ajuste no caixa de hoje.
   *
   * 2. PAGAMENTO DE COMISSÃO. Ele deu baixa no ledger (UNPAID → PAID_OUT_MANUAL)
   *    junto com a criação. Apagar só a transação deixaria comissões marcadas
   *    como pagas sem nenhum pagamento correspondente — o barbeiro perderia o
   *    valor sem rastro. Desfazer isso é outra operação, com estorno do ledger.
   */
  async deleteTransaction(tenantId: string, transactionId: string) {
    const found = await this.repo.findTransactionForDeletion(transactionId, tenantId);
    if (!found) throw new AppError('Lançamento não encontrado', 404);

    if (found.cashRegisterStatus === 'CLOSED') {
      throw new AppError(
        'Este lançamento pertence a um caixa já fechado. Registre um lançamento de ajuste no caixa atual em vez de apagá-lo.',
        400,
      );
    }

    if (found.type === 'COMMISSION_PAYMENT') {
      throw new AppError(
        'Pagamento de comissão não pode ser apagado: ele já deu baixa nas comissões do profissional.',
        400,
      );
    }

    // Transação de checkout (tem booking_id): apagar a receita sem desfazer o
    // checkout deixaria comissões devidas, pontos creditados e estoque descontado
    // para um atendimento sem receita correspondente. O reverso completo trata
    // tudo de uma vez — é o mesmo caminho que já roda quando um booking COMPLETED
    // é cancelado na agenda.
    if (found.bookingId && found.bookingStatus === 'COMPLETED') {
      await checkoutService.reverseFinalizedBooking(found.bookingId);
      await this.repo.revertBookingToConfirmed(found.bookingId);
    }

    await this.repo.deleteTransaction(transactionId, tenantId);
    return { deleted: true, bookingReverted: found.bookingId ?? undefined };
  }

  async getRecentTransactions(tenantId: string, limit = 50) {
    return this.repo.findRecentTransactions(tenantId, limit);
  }

  // === DASHBOARD & DRE ===
  async getDashboardMetrics(tenantId: string) {
    // TZ: início do dia no fuso da barbearia (não o midnight UTC do servidor).
    const startOfToday = getBrazilianDayStart(new Date());

    const [byType, currentRegister, pendingCommissionsTotal] = await Promise.all([
      this.repo.sumTransactionsByTypeSince(tenantId, startOfToday),
      this.getCurrentCashRegister(tenantId),
      this.repo.sumPendingCommissions(tenantId),
    ]);

    const sumByType = new Map<string, number>();
    for (const row of byType) sumByType.set(row.type, row.sum);

    const income = sumByType.get('INCOME') ?? 0;
    const expenses = sumByType.get('EXPENSE') ?? 0;
    const advances = sumByType.get('ADVANCE') ?? 0;
    const commissionsPaid = sumByType.get('COMMISSION_PAYMENT') ?? 0;

    return {
      todayIncome: income,
      todayExpenses: expenses,
      todayAdvances: advances,
      todayCommissionsPaid: commissionsPaid,
      netProfit: income - expenses - advances - commissionsPaid,
      cashRegisterOpen: !!currentRegister,
      cashRegisterBalance: currentRegister?.currentBalance ?? 0,
      pendingCommissionsTotal,
    };
  }

  // === COMMISSIONS ===
  /**
   * Saldo de comissão por barbeiro: comissões acumuladas (ledger UNPAID) menos
   * vales retirados. `currentBalanceDue` nunca é negativo.
   */
  async getBarberBalances(tenantId: string) {
    const [rows, accruedByBarber] = await Promise.all([
      this.repo.findBarberBalanceRows(tenantId),
      this.repo.sumAccruedCommissionsByBarber(tenantId),
    ]);

    return rows.map((r) => {
      const commissionsAccrued = accruedByBarber.get(r.id) ?? 0;
      return {
        id: r.id,
        name: r.name,
        commissionsAccrued,
        totalAdvancesTaken: r.advances,
        totalCommissionsPaid: r.commissionsPaid,
        currentBalanceDue: Math.max(commissionsAccrued - r.advances, 0),
      };
    });
  }
}

export const financeService = new FinanceService();
