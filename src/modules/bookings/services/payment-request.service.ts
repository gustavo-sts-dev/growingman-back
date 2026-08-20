import { prisma } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';
import { env } from '../../../config/env';
import { bookingRepository } from '../repositories/booking.repository';
import { mercadoPagoService } from '../../payments/services/mercadopago.service';
import type { z } from 'zod';
import type { createPaymentRequestSchema } from '../schemas/booking.schema';

type PaymentRequestInput = z.infer<typeof createPaymentRequestSchema>;

interface PaymentActor {
  userId: string;
  tenantId: string;
  role: string;
}

export class PaymentRequestService {
  async create(bookingId: string, input: PaymentRequestInput, actor: PaymentActor) {
    const booking = await prisma.booking.findFirst({
      where: { id: bookingId, tenant_id: actor.tenantId },
      include: {
        client: { select: { name: true, email: true, phone: true } },
        items: {
          include: {
            catalog_item: { select: { name: true } },
            barber_profile: { select: { user_id: true } },
          },
        },
        payments: { where: { status: 'PENDING' }, orderBy: { created_at: 'desc' } },
      },
    });
    if (!booking) throw new AppError('Agendamento não encontrado.', 404);
    if (booking.status !== 'CONFIRMED') {
      throw new AppError('A cobrança só pode ser criada para um atendimento confirmado.', 400);
    }
    if (actor.role === 'BARBER' && !booking.items.some((item) => item.barber_profile.user_id === actor.userId)) {
      throw new AppError('Você só pode cobrar atendimentos da sua própria agenda.', 403, 'FORBIDDEN');
    }

    const current = booking.payments.find(
      (payment) => payment.payment_method === input.method && Number(payment.amount) === input.amount,
    );
    if (current && (current.pix_payload || current.checkout_url)) {
      return this.toDto(current, booking.client?.phone ?? null, booking.client?.name ?? 'Cliente');
    }
    if (booking.payments.length > 0) {
      throw new AppError(
        'Já existe uma cobrança pendente para este atendimento. Use a cobrança já gerada ou aguarde a expiração antes de gerar outra.',
        409,
        'PAYMENT_ALREADY_PENDING',
      );
    }

    const accessToken = await bookingRepository.getTenantMpAccessToken(actor.tenantId);
    if (!accessToken) {
      throw new AppError('Conecte o Mercado Pago da barbearia antes de gerar cobranças.', 400);
    }

    const description = `Atendimento ${booking.items.map((item) => item.catalog_item.name).join(', ')}`;
    let gatewayTransactionId: string;
    let pixPayload: string | null = null;
    let pixQrBase64: string | null = null;
    let checkoutUrl: string | null = null;

    if (input.method === 'PIX') {
      const pix = await mercadoPagoService.createPixPayment({
        accessToken,
        value: input.amount,
        description,
        payerEmail: booking.client?.email ?? undefined,
        externalReference: booking.id,
      });
      gatewayTransactionId = pix.transactionId;
      pixPayload = pix.payload;
      pixQrBase64 = pix.encodedImage;
    } else {
      const preference = await mercadoPagoService.createCreditCheckoutPreference({
        accessToken,
        value: input.amount,
        description,
        payerEmail: booking.client?.email ?? undefined,
        externalReference: booking.id,
        notificationUrl: `${env.PUBLIC_API_URL}/api/webhooks/mercadopago?bookingId=${encodeURIComponent(booking.id)}`,
      });
      gatewayTransactionId = preference.preferenceId;
      checkoutUrl = preference.checkoutUrl;
    }

    const payment = await prisma.$transaction(async (tx) => {
      await tx.booking.update({
        where: { id: booking.id },
        data: { total_amount: input.amount },
      });
      // Hoje um agendamento contém um serviço. updateMany mantém compatibilidade
      // defensiva e garante que comissão use o valor final informado no checkout.
      await tx.bookingItem.updateMany({
        where: { booking_id: booking.id },
        data: { price_charged: input.amount },
      });
      return tx.payment.create({
        data: {
          tenant_id: actor.tenantId,
          booking_id: booking.id,
          gateway_provider: 'MERCADO_PAGO',
          gateway_transaction_id: gatewayTransactionId,
          payment_method: input.method,
          amount: input.amount,
          status: 'PENDING',
          checkout_url: checkoutUrl,
          pix_payload: pixPayload,
          pix_qr_base64: pixQrBase64,
        },
      });
    });

    return this.toDto(payment, booking.client?.phone ?? null, booking.client?.name ?? 'Cliente');
  }

  private toDto(payment: {
    id: string;
    payment_method: string | null;
    amount: unknown;
    checkout_url: string | null;
    pix_payload: string | null;
    pix_qr_base64: string | null;
  }, phone: string | null, clientName: string) {
    const method = payment.payment_method === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'PIX';
    const shareValue = method === 'PIX' ? payment.pix_payload : payment.checkout_url;
    const message = shareValue
      ? `Olá, ${clientName}! Segue a cobrança do seu atendimento no valor de R$ ${Number(payment.amount).toFixed(2).replace('.', ',')}: ${shareValue}`
      : null;
    return {
      id: payment.id,
      method,
      amount: Number(payment.amount),
      checkoutUrl: payment.checkout_url,
      pixPayload: payment.pix_payload,
      pixQrBase64: payment.pix_qr_base64,
      whatsapp: {
        connected: false,
        phone,
        message,
      },
    };
  }
}

export const paymentRequestService = new PaymentRequestService();
