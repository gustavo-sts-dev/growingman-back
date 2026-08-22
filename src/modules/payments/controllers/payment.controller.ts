import { FastifyReply, FastifyRequest } from 'fastify';
import { asaasService } from '../services/asaas.service';
import { mercadoPagoService } from '../services/mercadopago.service';
import { env } from '../../../config/env';
import { verifyMercadoPagoSignature } from '../utils/mp-signature';
import { decrypt } from '../../../shared/utils/crypto';
import {
  IPaymentRepository,
  paymentRepository,
  PaymentRecord,
} from '../repositories/payment.repository';
import { subscriptionService } from '../../tenants/services/subscription.service';
import { prismaBase } from '../../../shared/plugins/prisma';

export class PaymentController {
  // Injeção do repositório (DIP). O default usa a impl Prisma; testes injetam fake.
  constructor(private readonly repo: IPaymentRepository = paymentRepository) {}

  /**
   * Aplica a transição determinada pela validação reversa (zero-trust):
   *  - APPROVED: Payment→APPROVED, Booking→CONFIRMED, +Transaction INCOME.
   *  - REFUNDED: Payment→REFUNDED, Booking→CANCELLED.
   * A atomicidade ($transaction) vive no repositório. A comissão NÃO entra aqui
   * (fonte única = CommissionLedger no checkout — LAN-A7). `gatewayLabel` compõe
   * a descrição da Transaction.
   */
  private async processPaymentConfirmation(
    paymentRecord: PaymentRecord,
    realStatus: 'APPROVED' | 'REFUNDED',
    gatewayLabel: string,
  ): Promise<void> {
    if (realStatus === 'APPROVED') {
      await this.repo.approve({
        paymentId: paymentRecord.id,
        bookingId: paymentRecord.booking_id,
        tenantId: paymentRecord.tenant_id,
        amount: paymentRecord.amount,
        paymentMethod: paymentRecord.payment_method ?? '',
        gatewayLabel,
      });
      return;
    }
    await this.repo.refund(paymentRecord.id, paymentRecord.booking_id);
  }

  /**
   * Cobrança da MENSALIDADE da barbearia (assinatura Growingman).
   *
   * Estas cobranças não existem na tabela `Payment` — lá moram pagamentos de
   * corte feitos pelo cliente final. O que elas movem é a situação da assinatura
   * do tenant, e o vínculo é o id da assinatura no Asaas.
   *
   * Mantém o mesmo modelo Zero-Trust do resto do webhook: o payload diz o que
   * aconteceu, mas quem decide é a consulta à API do Asaas. Um POST forjado nesta
   * rota pública poderia, senão, reativar uma barbearia suspensa de graça.
   */
  private handleSaasSubscriptionCharge = async (
    req: FastifyRequest,
    reply: FastifyReply,
    event: string,
    paymentId: string,
    subscriptionId: string,
  ) => {
    const tenant = await prismaBase.tenant.findFirst({
      where: { asaas_subscription_id: subscriptionId },
      select: { id: true },
    });

    if (!tenant) {
      // 200 de propósito: um 4xx faria o Asaas reenviar em loop para sempre por
      // uma assinatura que simplesmente não é nossa.
      req.log.warn({ subscriptionId }, '[Asaas Webhook] Assinatura sem tenant correspondente.');
      return reply.send({ received: true, ignored: true, reason: 'Subscription not found' });
    }

    let status: string;
    try {
      status = (await asaasService.getPaymentStatus(paymentId)).status;
    } catch (error) {
      req.log.error(
        { err: error, paymentId, tenantId: tenant.id },
        '[Asaas Webhook] Falha na validação Zero-Trust da mensalidade.',
      );
      // 500 pede reenvio: melhor tentar de novo do que perder a inadimplência.
      return reply.status(500).send({ message: 'Erro ao validar mensalidade no gateway' });
    }

    if (status === 'RECEIVED' || status === 'CONFIRMED') {
      await subscriptionService.markPaid(tenant.id);
      req.log.info({ tenantId: tenant.id }, '[Asaas Webhook] Mensalidade paga, assinatura ativa.');
    } else if (status === 'OVERDUE') {
      await subscriptionService.markOverdue(tenant.id);
      req.log.warn({ tenantId: tenant.id }, '[Asaas Webhook] Mensalidade vencida, carência iniciada.');
    } else {
      req.log.info(
        { tenantId: tenant.id, event, status },
        '[Asaas Webhook] Mensalidade sem transição aplicável.',
      );
    }

    return reply.send({ received: true });
  };

  // Rota pública de Webhook chamada pelo Asaas (Zero-Trust Model)
  webhookAsaas = async (req: FastifyRequest, reply: FastifyReply) => {
    const payload = req.body as any;

    if (!payload || !payload.event || !payload.payment) {
      return reply.code(400).send({ message: 'Payload inválido' });
    }

    const { event, payment } = payload;
    const paymentId = payment.id;

    req.log.info({ event, paymentId }, '[Asaas Webhook] Notificação recebida.');

    // 0. Mensalidade do SaaS x pagamento de corte.
    //
    // O Asaas NÃO emite webhook de assinatura, só de COBRANÇA: o que chega quando a
    // mensalidade vence ou é paga é um evento de pagamento igual a este, e a única
    // coisa que o distingue é o campo `subscription`.
    //
    // Sem este desvio a mensalidade cairia na busca por `Payment` logo abaixo,
    // não acharia nada (ela nunca foi gravada lá — aquela tabela é de pagamento
    // de corte) e seria descartada como "Payment not found". A inadimplência
    // passaria despercebida.
    if (payment.subscription) {
      return this.handleSaasSubscriptionCharge(req, reply, event, paymentId, payment.subscription);
    }

    // 1. Procurar o Pagamento no nosso Banco usando Prisma
    // IMPORTANTE: Como é um webhook externo, não temos o tenantId no Header.
    // Busca GLOBAL (webhook externo, sem tenantStorage). O repo inclui o tenant.
    const paymentRecord = await this.repo.findByGatewayTransactionId(paymentId);

    if (!paymentRecord) {
      // Ignora silenciosamente para o Asaas não ficar retentando em loop eterno
      return reply.send({ received: true, ignored: true, reason: 'Payment not found in DB' });
    }

    // 2. Validação Reversa (Zero-Trust)
    // Vamos ignorar o payload do Asaas e perguntar diretamente para a API oficial do Asaas o status real.
    try {
      const realPaymentStatus = await asaasService.getPaymentStatus(paymentId);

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

    // 3. Busca GLOBAL do pagamento (webhook externo, sem tenantStorage).
    let paymentRecord = await this.repo.findByGatewayTransactionId(paymentId);

    // Checkout Pro cria primeiro uma preferência; o webhook posterior carrega o
    // id do pagamento real. A notification_url inclui bookingId para reconciliar
    // os dois identificadores sem confiar em valor ou status vindos do payload.
    const bookingId = typeof query.bookingId === 'string' ? query.bookingId : undefined;
    if (!paymentRecord && bookingId) {
      paymentRecord = await this.repo.findPendingByBookingId(bookingId);
      if (paymentRecord) {
        await this.repo.attachGatewayTransaction(paymentRecord.id, paymentId);
      }
    }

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
      const storedToken = paymentRecord.tenant.mp_access_token;
      if (!storedToken) {
        req.log.error({ tenantId: paymentRecord.tenant_id }, '[MP Webhook] Tenant sem mp_access_token.');
        return reply.status(500).send({ message: 'Tenant sem credencial do Mercado Pago' });
      }
      // SEC-6-1: cifrado em repouso (decrypt() passa valores legados adiante).
      const accessToken = decrypt(storedToken);

      const realPaymentStatus = await mercadoPagoService.getPaymentStatus(paymentId, accessToken);

      // 6. Máquina de estado baseada na verdade absoluta (lógica compartilhada).
      if (realPaymentStatus.status === 'APPROVED') {
        await this.processPaymentConfirmation(paymentRecord, 'APPROVED', 'Mercado Pago');
        req.log.info({ paymentId }, '[MP Webhook] Pagamento confirmado e validado.');
      } else if (realPaymentStatus.status === 'REFUNDED') {
        await this.processPaymentConfirmation(paymentRecord, 'REFUNDED', 'Mercado Pago');
        req.log.info({ paymentId }, '[MP Webhook] Pagamento estornado.');
      } else if (realPaymentStatus.status === 'FAILED') {
        await this.repo.fail(paymentRecord.id);
        req.log.info({ paymentId }, '[MP Webhook] Pagamento recusado/cancelado.');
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
