import { FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '../../../shared/plugins/prisma';
import { asaasService } from '../services/asaas.service';
import { mercadoPagoService } from '../services/mercadopago.service';
import { env } from '../../../config/env';

export class PaymentController {

  // Rota pública de Webhook chamada pelo Asaas (Zero-Trust Model)
  webhookAsaas = async (req: FastifyRequest, reply: FastifyReply) => {
    const payload = req.body as any;

    if (!payload || !payload.event || !payload.payment) {
      return reply.code(400).send({ message: 'Payload inválido' });
    }

    const { event, payment } = payload;
    const paymentId = payment.id;

    console.log(`[Asaas Webhook] Recebido evento ${event} para o pagamento ${paymentId}`);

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

      // 3. Máquina de Estado do Pagamento Baseada na Verdade Absoluta
      if (realPaymentStatus.status === 'RECEIVED' || realPaymentStatus.status === 'CONFIRMED') {
        
        await prisma.$transaction(async (tx) => {
          // Atualiza a tabela Payment
          await tx.payment.update({
            where: { id: paymentRecord.id },
            data: { status: 'APPROVED' }
          });

          // Atualiza o Agendamento (Booking)
          await tx.booking.update({
            where: { id: paymentRecord.booking_id },
            data: { status: 'CONFIRMED' }
          });

          // MÓDULO FINANCEIRO: Registrar a entrada automática
          const methodStr = paymentRecord.payment_method?.toUpperCase();
          const pMethod = ['CASH', 'PIX', 'CREDIT_CARD', 'DEBIT_CARD'].includes(methodStr || '') ? methodStr : 'OTHER';
          
          await tx.transaction.create({
            data: {
              tenant_id: paymentRecord.tenant_id,
              type: 'INCOME',
              amount: paymentRecord.amount,
              payment_method: pMethod as any,
              description: `Pgto Agendamento (Asaas) - Booking ${paymentRecord.booking_id.substring(0,6)}`
            }
          });

          // Comissão NÃO é registrada aqui: fonte única = CommissionLedger no
          // checkout (finalizeBooking). Ver LAN-A7.
        });

        console.log(`[Asaas Webhook] Pagamento ${paymentId} confirmado e validado!`);

      } else if (realPaymentStatus.status === 'REFUNDED') {
        
        await prisma.$transaction(async (tx) => {
          await tx.payment.update({
            where: { id: paymentRecord.id },
            data: { status: 'REFUNDED' }
          });

          await tx.booking.update({
            where: { id: paymentRecord.booking_id },
            data: { status: 'CANCELLED' }
          });
        });

      } else {
        console.log(`[Asaas Webhook] Status atual é ${realPaymentStatus.status}, aguardando...`);
      }

    } catch (error) {
      console.error(`[Asaas Webhook] Falha na validação Zero-Trust:`, error);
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

    console.log(`[MP Webhook] Recebida notificação para o pagamento ${paymentId ?? '(sem id)'}`);

    if (!paymentId) {
      // Sem id não há o que processar; devolve 200 para o MP não re-tentar em loop.
      return reply.send({ received: true, ignored: true, reason: 'No payment id in notification' });
    }

    // 2. VALIDAÇÃO DE ASSINATURA (x-signature).
    // O MP assina os webhooks. A verificação é HMAC-SHA256 sobre um "manifest"
    // (id + request-id + ts), comparado ao hash do header x-signature (v1=...).
    // TODO(SEC-2-1): implementar o cálculo do HMAC exatamente como a doc do MP
    // especifica (manifest `id:...;request-id:...;ts:...;`) e comparar com timing-safe.
    // Por ora o gancho está pronto: sem o secret configurado, apenas avisamos e
    // prosseguimos (para não travar em dev); com secret, ainda é um TODO validar.
    const signatureHeader = req.headers['x-signature'];
    if (!env.MERCADO_PAGO_WEBHOOK_SECRET) {
      console.warn(
        '[MP Webhook] MERCADO_PAGO_WEBHOOK_SECRET não configurado — assinatura NÃO validada (SEC-2-1). Prosseguindo (dev).'
      );
    } else if (!signatureHeader) {
      console.warn('[MP Webhook] Header x-signature ausente na notificação (SEC-2-1). Prosseguindo por ora.');
    } else {
      // TODO(SEC-2-1): validar signatureHeader com HMAC-SHA256(secret, manifest)
      // e rejeitar (401) se não bater. Gancho pronto; algoritmo a confirmar na doc.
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
      console.log(`[MP Webhook] Pagamento ${paymentId} já processado (${paymentRecord.status}). Ignorando.`);
      return reply.send({ received: true, alreadyProcessed: true });
    }

    // 5. Validação Reversa (Zero-Trust): ignoramos o payload do MP e perguntamos
    // à API oficial do MP o status REAL, usando o access token do tenant dono.
    try {
      const accessToken = paymentRecord.tenant.mp_access_token;
      if (!accessToken) {
        console.error(`[MP Webhook] Tenant ${paymentRecord.tenant_id} sem mp_access_token.`);
        return reply.status(500).send({ message: 'Tenant sem credencial do Mercado Pago' });
      }

      const realPaymentStatus = await mercadoPagoService.getPaymentStatus(paymentId, accessToken);

      // 6. Máquina de estado baseada na verdade absoluta (status normalizado).
      if (realPaymentStatus.status === 'APPROVED') {

        await prisma.$transaction(async (tx) => {
          // Atualiza a tabela Payment.
          await tx.payment.update({
            where: { id: paymentRecord.id },
            data: { status: 'APPROVED' },
          });

          // Atualiza o Agendamento (Booking).
          await tx.booking.update({
            where: { id: paymentRecord.booking_id },
            data: { status: 'CONFIRMED' },
          });

          // MÓDULO FINANCEIRO: Registrar a entrada automática (espelha o webhookAsaas).
          const methodStr = paymentRecord.payment_method?.toUpperCase();
          const pMethod = ['CASH', 'PIX', 'CREDIT_CARD', 'DEBIT_CARD'].includes(methodStr || '') ? methodStr : 'OTHER';

          await tx.transaction.create({
            data: {
              tenant_id: paymentRecord.tenant_id,
              type: 'INCOME',
              amount: paymentRecord.amount,
              payment_method: pMethod as any,
              description: `Pgto Agendamento (Mercado Pago) - Booking ${paymentRecord.booking_id.substring(0, 6)}`,
            },
          });

          // Comissão NÃO é registrada aqui: fonte única = CommissionLedger no
          // checkout (finalizeBooking). Ver LAN-A7.
        });

        console.log(`[MP Webhook] Pagamento ${paymentId} confirmado e validado!`);

      } else if (realPaymentStatus.status === 'REFUNDED') {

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

      } else {
        console.log(`[MP Webhook] Status atual é ${realPaymentStatus.status}, aguardando...`);
      }

    } catch (error) {
      console.error(`[MP Webhook] Falha na validação Zero-Trust:`, error);
      return reply.status(500).send({ message: 'Erro ao validar pagamento no gateway' });
    }

    return reply.send({ received: true });
  };
}

export const paymentController = new PaymentController();
