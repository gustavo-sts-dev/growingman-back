import { Prisma } from '@prisma/client';
import { prismaBase } from '../../../shared/plugins/prisma';

/**
 * ESCOPO DE TENANT: o webhook usa `prismaBase` de propósito. A callback do
 * gateway chega sem sessão e sem tenant — a chave é o id da transação no
 * gateway, e é justamente ela que REVELA o tenant (daí o `include: { tenant:
 * true }`). Filtrar por tenant aqui seria impossível: ainda não se sabe qual é.
 */

/** Registro de pagamento + tenant (credenciais do gateway) para o webhook. */
export interface PaymentRecord {
  id: string;
  tenant_id: string;
  booking_id: string;
  amount: Prisma.Decimal;
  status: string;
  payment_method: string | null;
  tenant: { mp_access_token: string | null };
}

export interface ConfirmationParams {
  paymentId: string;
  bookingId: string;
  tenantId: string;
  amount: Prisma.Decimal;
  paymentMethod: string;
  gatewayLabel: string;
}

/**
 * ABSTRAÇÃO de acesso a dados de PAGAMENTOS (DIP). Encapsula a atomicidade das
 * transições do webhook: approve (payment→APPROVED, booking→CONFIRMED, +INCOME) e
 * refund (payment→REFUNDED, booking→CANCELLED). A validação de assinatura, o
 * zero-trust e a idempotência ficam no controller (fluxo do webhook).
 */
export interface IPaymentRepository {
  findByGatewayTransactionId(gatewayTransactionId: string): Promise<PaymentRecord | null>;
  findPendingByBookingId(bookingId: string): Promise<PaymentRecord | null>;
  attachGatewayTransaction(paymentId: string, gatewayTransactionId: string): Promise<void>;
  fail(paymentId: string): Promise<void>;
  approve(params: ConfirmationParams): Promise<void>;
  refund(paymentId: string, bookingId: string): Promise<void>;
}

// Método de pagamento do Payment → enum de Transaction.
function normalizePaymentMethod(method?: string | null): string {
  const upper = method?.toUpperCase();
  return ['CASH', 'PIX', 'CREDIT_CARD', 'DEBIT_CARD'].includes(upper || '') ? upper! : 'OTHER';
}

export class PrismaPaymentRepository implements IPaymentRepository {
  async findByGatewayTransactionId(gatewayTransactionId: string): Promise<PaymentRecord | null> {
    return prismaBase.payment.findFirst({
      where: { gateway_transaction_id: gatewayTransactionId },
      include: { tenant: true },
    }) as unknown as Promise<PaymentRecord | null>;
  }

  async findPendingByBookingId(bookingId: string): Promise<PaymentRecord | null> {
    return prismaBase.payment.findFirst({
      where: { booking_id: bookingId, status: 'PENDING' },
      include: { tenant: true },
      orderBy: { created_at: 'desc' },
    }) as unknown as Promise<PaymentRecord | null>;
  }

  async attachGatewayTransaction(paymentId: string, gatewayTransactionId: string): Promise<void> {
    await prismaBase.payment.update({
      where: { id: paymentId },
      data: { gateway_transaction_id: gatewayTransactionId },
    });
  }

  async fail(paymentId: string): Promise<void> {
    await prismaBase.payment.update({ where: { id: paymentId }, data: { status: 'FAILED' } });
  }

  async approve(params: ConfirmationParams): Promise<void> {
    await prismaBase.$transaction(async (tx) => {
      await tx.payment.update({ where: { id: params.paymentId }, data: { status: 'APPROVED' } });
      await tx.booking.update({ where: { id: params.bookingId }, data: { status: 'CONFIRMED' } });
      await tx.transaction.create({
        data: {
          tenant_id: params.tenantId,
          booking_id: params.bookingId,
          type: 'INCOME',
          amount: params.amount,
          payment_method: normalizePaymentMethod(params.paymentMethod) as never,
          description: `Pgto Agendamento (${params.gatewayLabel}) - Booking ${params.bookingId.substring(0, 6)}`,
        },
      });
    });
  }

  async refund(paymentId: string, bookingId: string): Promise<void> {
    await prismaBase.$transaction(async (tx) => {
      await tx.payment.update({ where: { id: paymentId }, data: { status: 'REFUNDED' } });
      await tx.booking.update({ where: { id: bookingId }, data: { status: 'CANCELLED' } });
    });
  }
}

export const paymentRepository = new PrismaPaymentRepository();
