import { Prisma } from '@prisma/client';
import { prisma } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';
import type { TransactionInput } from '../schemas/finance.schema';

export class FinanceService {
  // === CASH REGISTER ===
  async getCurrentCashRegister(tenantId: string) {
    const register = await prisma.cashRegister.findFirst({
      where: { tenant_id: tenantId, status: 'OPEN' },
      orderBy: { opened_at: 'desc' },
      include: {
        transactions: true
      }
    });

    if (!register) return null;

    let currentBalance = Number(register.opening_balance);
    for (const tx of register.transactions) {
      if (tx.type === 'INCOME') currentBalance += Number(tx.amount);
      if (tx.type === 'EXPENSE') currentBalance -= Number(tx.amount);
    }

    return { ...register, currentBalance };
  }

  async openCashRegister(tenantId: string, data: { openingBalance: number; notes?: string }) {
    const existingOpen = await this.getCurrentCashRegister(tenantId);
    if (existingOpen) {
      throw new AppError('There is already an open cash register for this tenant', 400);
    }

    return await prisma.cashRegister.create({
      data: {
        tenant_id: tenantId,
        opening_balance: data.openingBalance,
        status: 'OPEN',
        notes: data.notes
      }
    });
  }

  async closeCashRegister(tenantId: string, data: { closingBalance: number; notes?: string }) {
    const current = await this.getCurrentCashRegister(tenantId);
    if (!current) {
      throw new AppError('No open cash register found', 404);
    }

    return await prisma.cashRegister.update({
      where: { id: current.id },
      data: {
        status: 'CLOSED',
        closed_at: new Date(),
        closing_balance: data.closingBalance,
        notes: data.notes ? `${current.notes || ''}\nClosing Note: ${data.notes}`.trim() : current.notes
      }
    });
  }

  // === TRANSACTIONS ===
  async createTransaction(tenantId: string, data: TransactionInput) {
    let cashRegisterId: string | undefined;

    // Se a transação for em DINHEIRO (CASH), exige que o caixa esteja aberto
    if (data.paymentMethod === 'CASH') {
      const current = await this.getCurrentCashRegister(tenantId);
      if (!current) {
        throw new AppError('Não é possível lançar transações em dinheiro com o caixa fechado', 400);
      }
      cashRegisterId = current.id;
    }

    // Se for Vale ou Pagamento de Comissão, verifica se o barbeiro existe
    if (data.type === 'ADVANCE' || data.type === 'COMMISSION_PAYMENT') {
      if (!data.barberProfileId) {
        throw new AppError('Barbeiro é obrigatório para vales e pagamentos de comissão', 400);
      }
      const barber = await prisma.barberProfile.findFirst({
        where: { id: data.barberProfileId, tenant_id: tenantId },
        select: { id: true },
      });
      if (!barber) throw new AppError('Barbeiro não encontrado', 404);
    }

    // Pagamento de comissão: quita o saldo devedor liquidando o ledger (UNPAID -> PAID).
    if (data.type === 'COMMISSION_PAYMENT' && data.barberProfileId) {
      return prisma.$transaction(async (tx) => {
        const created = await tx.transaction.create({
          data: {
            tenant_id: tenantId,
            type: data.type,
            amount: new Prisma.Decimal(data.amount),
            payment_method: data.paymentMethod,
            description: data.description ?? null,
            cash_register_id: cashRegisterId,
            barber_profile_id: data.barberProfileId,
          },
        });

        await tx.commissionLedger.updateMany({
          where: {
            tenant_id: tenantId,
            barber_profile_id: data.barberProfileId!,
            status: 'UNPAID',
          },
          data: { status: 'PAID_OUT_MANUAL' },
        });

        return created;
      });
    }

    return prisma.transaction.create({
      data: {
        tenant_id: tenantId,
        type: data.type,
        amount: new Prisma.Decimal(data.amount),
        payment_method: data.paymentMethod,
        description: data.description ?? null,
        cash_register_id: cashRegisterId,
        barber_profile_id: data.barberProfileId ?? null,
      },
    });
  }

  async getRecentTransactions(tenantId: string, limit = 50) {
    return await prisma.transaction.findMany({
      where: { tenant_id: tenantId },
      orderBy: { created_at: 'desc' },
      take: limit,
      include: {
        barber_profile: {
          include: { user: { select: { name: true } } }
        }
      }
    });
  }

  // === DASHBOARD & DRE ===
  async getDashboardMetrics(tenantId: string) {
    // Pega todas as transações de HOJE
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const todayTransactions = await prisma.transaction.findMany({
      where: {
        tenant_id: tenantId,
        created_at: { gte: startOfToday }
      }
    });

    const income = todayTransactions.filter(t => t.type === 'INCOME').reduce((acc, t) => acc + Number(t.amount), 0);
    const expenses = todayTransactions.filter(t => t.type === 'EXPENSE').reduce((acc, t) => acc + Number(t.amount), 0);
    const advances = todayTransactions.filter(t => t.type === 'ADVANCE').reduce((acc, t) => acc + Number(t.amount), 0);
    const commissionsPaid = todayTransactions.filter(t => t.type === 'COMMISSION_PAYMENT').reduce((acc, t) => acc + Number(t.amount), 0);

    const netProfit = income - expenses - advances - commissionsPaid;

    // Saldo atual do caixa aberto (se houver) e total de comissões pendentes.
    const currentRegister = await this.getCurrentCashRegister(tenantId);
    const pendingCommissions = await prisma.commissionLedger.aggregate({
      where: { tenant_id: tenantId, status: 'UNPAID' },
      _sum: { amount_due: true },
    });

    return {
      todayIncome: income,
      todayExpenses: expenses,
      todayAdvances: advances,
      todayCommissionsPaid: commissionsPaid,
      netProfit,
      cashRegisterOpen: !!currentRegister,
      cashRegisterBalance: currentRegister?.currentBalance ?? 0,
      pendingCommissionsTotal: Number(pendingCommissions._sum.amount_due ?? 0),
    };
  }

  // === COMMISSIONS ===
  /**
   * Calcula o saldo de comissão de cada barbeiro com dados REAIS:
   *  - commissionsAccrued: soma das comissões geradas (CommissionLedger UNPAID)
   *  - totalAdvancesTaken:  vales já retirados (transactions ADVANCE)
   *  - currentBalanceDue:   o que ainda há a pagar (comissões em aberto - vales)
   */
  async getBarberBalances(tenantId: string) {
    const profiles = await prisma.barberProfile.findMany({
      where: { tenant_id: tenantId },
      include: {
        user: { select: { name: true } },
        transactions: {
          where: { type: { in: ['ADVANCE', 'COMMISSION_PAYMENT'] } },
          select: { type: true, amount: true },
        },
      },
    });

    // Comissões em aberto agregadas por barbeiro (uma única query).
    const ledgerByBarber = await prisma.commissionLedger.groupBy({
      by: ['barber_profile_id'],
      where: { tenant_id: tenantId, status: 'UNPAID' },
      _sum: { amount_due: true },
    });

    const accruedMap = new Map<string, number>();
    for (const row of ledgerByBarber) {
      accruedMap.set(row.barber_profile_id, Number(row._sum.amount_due ?? 0));
    }

    return profiles.map((p) => {
      const totalAdvances = p.transactions
        .filter((t) => t.type === 'ADVANCE')
        .reduce((sum, t) => sum + Number(t.amount), 0);
      const totalPaid = p.transactions
        .filter((t) => t.type === 'COMMISSION_PAYMENT')
        .reduce((sum, t) => sum + Number(t.amount), 0);

      const commissionsAccrued = accruedMap.get(p.id) ?? 0;
      // Saldo a pagar nunca é negativo (vales já adiantados abatem o devido).
      const currentBalanceDue = Math.max(commissionsAccrued - totalAdvances, 0);

      return {
        id: p.id,
        name: p.user.name,
        commissionsAccrued,
        totalAdvancesTaken: totalAdvances,
        totalCommissionsPaid: totalPaid,
        currentBalanceDue,
      };
    });
  }
}

export const financeService = new FinanceService();
