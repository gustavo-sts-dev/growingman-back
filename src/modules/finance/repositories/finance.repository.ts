import { CashRegister, Prisma, Transaction } from '@prisma/client';
import { prisma } from '../../../shared/plugins/prisma';

export interface OpenRegisterData {
  tenantId: string;
  openingBalance: number;
  notes?: string;
}

export interface CloseRegisterData {
  closingBalance: number;
  notes: string | null;
}

export interface CreateTransactionData {
  tenantId: string;
  type: string;
  amount: Prisma.Decimal;
  paymentMethod: string;
  description: string | null;
  cashRegisterId?: string;
  barberProfileId?: string | null;
}

/** Transação reduzida às colunas usadas no cálculo de saldo do caixa. */
export interface RegisterTransaction {
  type: string;
  amount: number;
}

export interface TransactionByType {
  type: string;
  sum: number;
}

/** Dados de um barbeiro para o cálculo de saldo de comissões. */
export interface BarberBalanceRow {
  id: string;
  name: string;
  advances: number;
  commissionsPaid: number;
}

/**
 * ABSTRAÇÃO de acesso a dados FINANCEIROS (DIP). Inclui a atomicidade do
 * pagamento de comissão (transação + baixa do ledger) via
 * `createCommissionPayment`. Agregações (groupBy/_sum) vivem aqui; a matemática
 * de saldo e as regras vivem no serviço.
 */
/** Só o que a regra de exclusão precisa decidir: tipo, caixa e vínculo com booking. */
export interface TransactionForDeletion {
  id: string;
  type: string;
  cashRegisterStatus: string | null;
  /** Id do booking que originou esta transação (checkout), se houver. */
  bookingId: string | null;
  /** Status do booking vinculado, para decidir se precisa reverter. */
  bookingStatus: string | null;
}

export interface IFinanceRepository {
  findOpenRegister(tenantId: string): Promise<CashRegister | null>;
  findRegisterTransactions(registerId: string): Promise<RegisterTransaction[]>;
  openRegister(data: OpenRegisterData): Promise<CashRegister>;
  closeRegister(registerId: string, data: CloseRegisterData): Promise<CashRegister>;

  barberExists(barberProfileId: string, tenantId: string): Promise<boolean>;
  createTransaction(data: CreateTransactionData): Promise<Transaction>;
  /** Cria a transação de comissão E baixa o ledger UNPAID → PAID, atomicamente. */
  createCommissionPayment(data: CreateTransactionData): Promise<Transaction>;

  findTransactionForDeletion(id: string, tenantId: string): Promise<TransactionForDeletion | null>;
  deleteTransaction(id: string, tenantId: string): Promise<void>;
  /** Reverte um booking COMPLETED para CONFIRMED (pós-exclusão de receita). */
  revertBookingToConfirmed(bookingId: string): Promise<void>;

  findRecentTransactions(tenantId: string, limit: number): Promise<unknown[]>;

  sumTransactionsByTypeSince(tenantId: string, since: Date): Promise<TransactionByType[]>;
  sumPendingCommissions(tenantId: string): Promise<number>;

  findBarberBalanceRows(tenantId: string): Promise<BarberBalanceRow[]>;
  /** Comissões UNPAID somadas por barbeiro (barber_profile_id → total). */
  sumAccruedCommissionsByBarber(tenantId: string): Promise<Map<string, number>>;
}

export class PrismaFinanceRepository implements IFinanceRepository {
  async findOpenRegister(tenantId: string): Promise<CashRegister | null> {
    return prisma.cashRegister.findFirst({
      where: { tenant_id: tenantId, status: 'OPEN' },
      orderBy: { opened_at: 'desc' },
    });
  }

  async findRegisterTransactions(registerId: string): Promise<RegisterTransaction[]> {
    const rows = await prisma.transaction.findMany({
      where: { cash_register_id: registerId },
      select: { type: true, amount: true },
    });
    return rows.map((r) => ({ type: r.type, amount: Number(r.amount) }));
  }

  async openRegister(data: OpenRegisterData): Promise<CashRegister> {
    return prisma.cashRegister.create({
      data: {
        tenant_id: data.tenantId,
        opening_balance: data.openingBalance,
        status: 'OPEN',
        notes: data.notes,
      },
    });
  }

  async closeRegister(registerId: string, data: CloseRegisterData): Promise<CashRegister> {
    return prisma.cashRegister.update({
      where: { id: registerId },
      data: {
        status: 'CLOSED',
        closed_at: new Date(),
        closing_balance: data.closingBalance,
        notes: data.notes,
      },
    });
  }

  async barberExists(barberProfileId: string, tenantId: string): Promise<boolean> {
    const barber = await prisma.barberProfile.findFirst({
      where: { id: barberProfileId, tenant_id: tenantId },
      select: { id: true },
    });
    return barber !== null;
  }

  /**
   * Payload na forma ESCALAR (`tenant_id`), e não de relação (`tenant: { connect }`).
   *
   * Não é gosto: a extensão de isolamento (`shared/plugins/prisma.ts`) injeta
   * `tenant_id` em toda escrita que não o traga, e o Prisma recusa um create com
   * as duas formas juntas — "Unknown argument `tenant_id`". Era o único create do
   * código na forma de relação, e o lançamento manual (despesa, receita, vale,
   * pagamento de comissão) quebrou quando a extensão passou a escopar `create`.
   *
   * Na forma escalar a extensão também consegue fazer o trabalho dela: só dá para
   * conferir que o tenant gravado é o da requisição se ele estiver no payload.
   */
  private buildTransactionData(data: CreateTransactionData): Prisma.TransactionUncheckedCreateInput {
    return {
      tenant_id: data.tenantId,
      type: data.type as never,
      amount: data.amount,
      payment_method: data.paymentMethod as never,
      description: data.description,
      cash_register_id: data.cashRegisterId ?? null,
      barber_profile_id: data.barberProfileId ?? null,
    };
  }

  async createTransaction(data: CreateTransactionData): Promise<Transaction> {
    return prisma.transaction.create({ data: this.buildTransactionData(data) });
  }

  async createCommissionPayment(data: CreateTransactionData): Promise<Transaction> {
    return prisma.$transaction(async (tx) => {
      const created = await tx.transaction.create({ data: this.buildTransactionData(data) });
      await tx.commissionLedger.updateMany({
        where: {
          tenant_id: data.tenantId,
          barber_profile_id: data.barberProfileId!,
          status: 'UNPAID',
        },
        data: { status: 'PAID_OUT_MANUAL' },
      });
      return created;
    });
  }

  async findTransactionForDeletion(
    id: string,
    tenantId: string,
  ): Promise<TransactionForDeletion | null> {
    const found = await prisma.transaction.findFirst({
      where: { id, tenant_id: tenantId },
      select: {
        id: true,
        type: true,
        cash_register: { select: { status: true } },
        booking_id: true,
        booking: { select: { status: true } },
      },
    });
    if (!found) return null;
    return {
      id: found.id,
      type: found.type,
      cashRegisterStatus: found.cash_register?.status ?? null,
      bookingId: found.booking_id ?? null,
      bookingStatus: found.booking?.status ?? null,
    };
  }

  async deleteTransaction(id: string, tenantId: string): Promise<void> {
    // tenant_id no where (e não só no id): mesmo com o id certo, transação de
    // outra barbearia não é apagável.
    await prisma.transaction.deleteMany({ where: { id, tenant_id: tenantId } });
  }

  async revertBookingToConfirmed(bookingId: string): Promise<void> {
    await prisma.booking.update({
      where: { id: bookingId },
      data: { status: 'CONFIRMED' },
    });
  }

  async findRecentTransactions(tenantId: string, limit: number): Promise<unknown[]> {
    return prisma.transaction.findMany({
      where: { tenant_id: tenantId },
      orderBy: { created_at: 'desc' },
      take: limit,
      include: {
        barber_profile: { include: { user: { select: { name: true } } } },
        booking: {
          select: {
            id: true,
            status: true,
            client: { select: { name: true } },
          },
        },
      },
    });
  }

  async sumTransactionsByTypeSince(tenantId: string, since: Date): Promise<TransactionByType[]> {
    const rows = await prisma.transaction.groupBy({
      by: ['type'],
      where: { tenant_id: tenantId, created_at: { gte: since } },
      _sum: { amount: true },
    });
    return rows.map((r) => ({ type: r.type, sum: Number(r._sum.amount ?? 0) }));
  }

  async sumPendingCommissions(tenantId: string): Promise<number> {
    const agg = await prisma.commissionLedger.aggregate({
      where: { tenant_id: tenantId, status: 'UNPAID' },
      _sum: { amount_due: true },
    });
    return Number(agg._sum.amount_due ?? 0);
  }

  async findBarberBalanceRows(tenantId: string): Promise<BarberBalanceRow[]> {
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

    return profiles.map((p) => {
      const advances = p.transactions
        .filter((t) => t.type === 'ADVANCE')
        .reduce((sum, t) => sum + Number(t.amount), 0);
      const commissionsPaid = p.transactions
        .filter((t) => t.type === 'COMMISSION_PAYMENT')
        .reduce((sum, t) => sum + Number(t.amount), 0);
      return { id: p.id, name: p.user.name, advances, commissionsPaid };
    });
  }

  async sumAccruedCommissionsByBarber(tenantId: string): Promise<Map<string, number>> {
    const rows = await prisma.commissionLedger.groupBy({
      by: ['barber_profile_id'],
      where: { tenant_id: tenantId, status: 'UNPAID' },
      _sum: { amount_due: true },
    });
    const map = new Map<string, number>();
    for (const r of rows) map.set(r.barber_profile_id, Number(r._sum.amount_due ?? 0));
    return map;
  }
}

export const financeRepository = new PrismaFinanceRepository();
