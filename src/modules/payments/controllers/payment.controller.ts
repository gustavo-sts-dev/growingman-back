import { FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '../../../shared/plugins/prisma';
import { asaasService } from '../services/asaas.service';
import { mercadoPagoService } from '../services/mercadopago.service';
import { env } from '../../../config/env';
import { verifyMercadoPagoSignature } from '../utils/mp-signature';

// Normaliza o método de pagamento do Payment para o enum de Transaction.
function normalizePaymentMethod(method?: string | null): string {
  const upper = method?.toUpperCase();
  return ['CASH', 'PIX', 'CREDIT_CARD', 'DEBIT_CARD'].includes(upper || '') ? upper! : 'OTHER';
}

export class PaymentController {

  /**
   * Lógica compartilhada entre os webhooks (Asaas e Mercado Pago) após a
   * validação reversa (zero-trust) ter determinado o status REAL do pagamento.
   *
   * - APPROVED: Payment→APPROVED, Booking→CONFIRMED e cria a Transaction INCOME
   *   (entrada de caixa). A comissão NÃO entra aqui — fonte única é o
   *   CommissionLedger no checkout (finalizeBooking). Ver LAN-A7.
   * - REFUNDED: Payment→REFUNDED e Booking→CANCELLED.
   *
   * Tudo numa $transaction para atomicidade. `gatewayLabel` só compõe a
   * descrição da Transaction (ex.: "Asaas" / "Mercado Pago").
   */
  private async processPaymentConfirmation(
    paymentRecord: {
      id: string;
      tenant_id: string;
      booking_id: string;
      amount: unknown;
      payment_method?: string | null;
    },
    realStatus: 'APPROVED' | 'REFUNDED',
    gatewayLabel: string,
  ): Promise<void> {
    if (realStatus === 'APPROVED') {
      await prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { id: paymentRecord.id },
          data: { status: 'APPROVED' },
        });

        await tx.booking.update({
          where: { id: paymentRecord.booking_id },
          data: { status: 'CONFIRMED' },
        });

        await tx.transaction.create({
          data: {
            tenant_id: paymentRecord.tenant_id,
            type: 'INCOME',
            amount: paymentRecord.amount as never,
            payment_method: normalizePaymentMethod(paymentRecord.payment_method) as never,
            description: `Pgto Agendamento (${gatewayLabel}) - Booking ${paymentRecord.booking_id.substring(0, 6)}`,
          },
        });
      });
      return;
    }

    // REFUNDED
    await prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: paymentRecord.id },
        data: { status: 'REFUNDED' },
      });
      await tx.booking.update({
        where: { id: paymentRecord.booking_id },
        data: { status: 'CANCELLED' },
      });
    });
  }

  // Rota pública de Webhook chamada pelo Asaas (Zero-Trust Model)
  webhookAsaas = async (req: FastifyRequest, reply: FastifyReply) => {
    const payload = req.body as any;

    if (!payload || !payload.event || !payload.payment) {
      return reply.code(400).send({ message: 'Payload inválido' });
    }

    const { event, payment } = payload;
    const paymentId = payment.id;

    req.log.info({ event, paymentId }, '[Asaas Webhook] Notificação recebida.');

    // 1. Procurar o Pagamento no nosso Banco usando Prisma
    // IMPORTANTE: Como é um webhook externo, não temos o tenantId no Header.
    // O Prisma fará uma busca global aqui, por isso não usamos o tenantStorage neste controller.
    const paymentRecord = await prisma.payment.findFirst({
      where: { gateway_transaction_id: paymentId },
      include: {
        tenant: true
        // booking.items não é mais incluído: a comissão do barbeiro tem
        // fonte única = CommissionLedger no checkout (finalizeBooking). Ver LAN-A7.
      }
    });

    if (!paymentRecord) {
      // Ignora silenciosamente para o Asaas não ficar retentando em loop eterno
      return reply.send({ received: true, ignored: true, reason: 'Payment not found in DB' });
    }

    // 2. Validação Reversa (Zero-Trust)
    // Vamos ignorar o payload do Asaas e perguntar diretamente para a API oficial do Asaas o status real.
    try {
      const asaasApiKey = paymentRecord.tenant.asaas_wallet_id || undefined;
      const realPaymentStatus = await asaasService.getPaymentStatus(paymentId, asaasApiKey);

      // 3. Máquina de Estado do Pagamento (lógica compartilhada com o webhook MP).
      if (realPaymentStatus.status === 'RECEIVED' || realPaymentStatus.status === 'CONFIRMED') {
        await this.processPaymentConfirmation(paymentRecord, 'APPROVED', 'Asaas');
        req.log.info({ paymentId }, '[Asaas Webhook] Pagamento confirmado e validado.');
      } else if (realPaymentStatus.status === 'REFUNDED') {
        await this.processPaymentConfirmation(paymentRecord, 'REFUNDED', 'Asaas');
        req.log.info({ paymentId }, '[Asaas Webhook] Pagamento estornado.');
      } else {
        req.log.info({ paymentId, status: realPaymentStatus.status }, '[Asaas Webhook] Aguardando status final.');
      }

    } catch (error) {
      req.log.error({ err: error, paymentId }, '[Asaas Webhook] Falha na validação Zero-Trust.');
      return reply.status(500).send({ message: 'Erro ao validar fatura no gateway' });
    }

    return reply.send({ received: true });
  };

  // Rota pública de Webhook chamada pelo Mercado Pago (Zero-Trust Model).
  // Espelha webhookAsaas: NÃO confia no payload, reconsulta o status real no MP,
  // e numa transação confirma Payment→APPROVED / Booking→CONFIRMED + Transaction.
  webhookMercadoPago = async (req: FastifyRequest, reply: FastifyReply) => {
    // 1. Extração ROBUSTA do paymentId.
    // O MP envia a notificação em formatos diferentes conforme o tipo:
    //   - Query string:  ?data.id=123&type=payment  (ou ?id=123&topic=payment)
    //   - Body (JSON):   { action, type, data: { id } }  |  { resource, topic }
    // TODO(conferir com credencial real): confirmar o formato exato do MP em
    // produção (Webhooks v2 vs. IPN legado) e refinar a extração se necessário.
    const query = (req.query ?? {}) as Record<string, any>;
    const body = (req.body ?? {}) as Record<string, any>;

    const rawPaymentId =
      query['data.id'] ??
      query['id'] ??
      body?.data?.id ??
      body?.id ??
      // IPN legado: resource pode ser uma URL terminando no id do pagamento.
      (typeof body?.resource === 'string'
        ? body.resource.split('/').filter(Boolean).pop()
        : undefined);

    const paymentId = rawPaymentId != null ? String(rawPaymentId) : undefined;

    req.log.info({ paymentId: paymentId ?? null }, '[MP Webhook] Notificação recebida.');

    if (!paymentId) {
      // Sem id não há o que processar; devolve 200 para o MP não re-tentar em loop.
      return reply.send({ received: true, ignored: true, reason: 'No payment id in notification' });
    }

    // 2. VALIDAÇÃO DE ASSINATURA (x-signature) — SEC-2-1.
    // Política fail-closed em produção / fail-open só em dev:
    //  - Com MERCADO_PAGO_WEBHOOK_SECRET configurado: HMAC-SHA256 é OBRIGATÓRIO.
    //    Assinatura ausente/inválida → 401, sem tocar no banco.
    //  - Sem o secret (dev/local): prossegue com um aviso, para não travar testes
    //    manuais. NUNCA rode produção sem o secret.
    if (env.MERCADO_PAGO_WEBHOOK_SECRET) {
      const signatureHeader = req.headers['x-signature'] as string | undefined;
      const requestId = req.headers['x-request-id'] as string | undefined;

      const valid = verifyMercadoPagoSignature({
        secret: env.MERCADO_PAGO_WEBHOOK_SECRET,
        signatureHeader,
        requestId,
        dataId: paymentId,
      });

      if (!valid) {
        req.log.warn(
          { paymentId, hasSignature: Boolean(signatureHeader) },
          '[MP Webhook] Assinatura HMAC inválida ou ausente (SEC-2-1). Rejeitando.',
        );
        return reply.status(401).send({ message: 'Assinatura do webhook inválida' });
      }
    } else {
      req.log.warn(
        '[MP Webhook] MERCADO_PAGO_WEBHOOK_SECRET não configurado — assinatura NÃO validada (SEC-2-1). Só aceitável em dev.',
      );
    }

    // 3. Procurar o Pagamento no nosso Banco (busca GLOBAL, sem tenantStorage —
    // é webhook externo, igual o webhookAsaas faz).
    const paymentRecord = await prisma.payment.findFirst({
      where: { gateway_transaction_id: paymentId },
      include: {
        tenant: true,
        // booking.items não é mais incluído: a comissão do barbeiro tem
        // fonte única = CommissionLedger no checkout (finalizeBooking). Ver LAN-A7.
      },
    });

    if (!paymentRecord) {
      // Ignora silenciosamente para o MP não ficar re-tentando em loop eterno.
      return reply.send({ received: true, ignored: true, reason: 'Payment not found in DB' });
    }

    // 4. IDEMPOTÊNCIA: se o Payment já foi processado (APPROVED/REFUNDED),
    // retorna cedo — não reprocessa nem duplica Transaction.
    if (paymentRecord.status === 'APPROVED' || paymentRecord.status === 'REFUNDED') {
      req.log.info({ paymentId, status: paymentRecord.status }, '[MP Webhook] Já processado. Ignorando.');
      return reply.send({ received: true, alreadyProcessed: true });
    }

    // 5. Validação Reversa (Zero-Trust): ignoramos o payload do MP e perguntamos
    // à API oficial do MP o status REAL, usando o access token do tenant dono.
    try {
      const accessToken = paymentRecord.tenant.mp_access_token;
      if (!accessToken) {
        req.log.error({ tenantId: paymentRecord.tenant_id }, '[MP Webhook] Tenant sem mp_access_token.');
        return reply.status(500).send({ message: 'Tenant sem credencial do Mercado Pago' });
      }

      const realPaymentStatus = await mercadoPagoService.getPaymentStatus(paymentId, accessToken);

      // 6. Máquina de estado baseada na verdade absoluta (lógica compartilhada).
      if (realPaymentStatus.status === 'APPROVED') {
        await this.processPaymentConfirmation(paymentRecord, 'APPROVED', 'Mercado Pago');
        req.log.info({ paymentId }, '[MP Webhook] Pagamento confirmado e validado.');
      } else if (realPaymentStatus.status === 'REFUNDED') {
        await this.processPaymentConfirmation(paymentRecord, 'REFUNDED', 'Mercado Pago');
        req.log.info({ paymentId }, '[MP Webhook] Pagamento estornado.');
      } else {
        req.log.info({ paymentId, status: realPaymentStatus.status }, '[MP Webhook] Aguardando status final.');
      }

    } catch (error) {
      req.log.error({ err: error, paymentId }, '[MP Webhook] Falha na validação Zero-Trust.');
      return reply.status(500).send({ message: 'Erro ao validar pagamento no gateway' });
    }

    return reply.send({ received: true });
  };
}

export const paymentController = new PaymentController();
