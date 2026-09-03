import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import { PaymentController } from './payment.controller';
import { prisma } from '../../../shared/plugins/prisma';
import { mercadoPagoService } from '../services/mercadopago.service';
import { env } from '../../../config/env';
import { prismaBase } from '../../../shared/plugins/prisma';
import { asaasService } from '../services/asaas.service';
import { subscriptionService } from '../../tenants/services/subscription.service';

// Mock do Prisma. $transaction executa o callback com um "tx" que reusa os
// mesmos mocks (payment/booking/transaction) — suficiente para asserções.
vi.mock('../../../shared/plugins/prisma', () => {
  const payment = { findFirst: vi.fn(), update: vi.fn() };
  const booking = { update: vi.fn() };
  const transaction = { create: vi.fn() };
  const $transaction = vi.fn(async (cb: any) => cb({ payment, booking, transaction }));
  // MESMAS instâncias nos dois clients: o repositório de pagamentos passou a usar
  // `prismaBase` (webhook não tem tenant para escopar), e os testes continuam
  // configurando os mocks por `prisma` — apontar para o mesmo objeto mantém as
  // duas visões coerentes.
  return {
    prisma: { payment, booking, transaction, $transaction },
    // O desvio da mensalidade SaaS roda fora de requisição (webhook, sem
    // tenantStorage) e por isso usa o client sem escopo de tenant.
    prismaBase: { payment, booking, transaction, $transaction, tenant: { findFirst: vi.fn() } },
  };
});

vi.mock('../../tenants/services/subscription.service', () => ({
  subscriptionService: { markPaid: vi.fn(), markOverdue: vi.fn() },
}));

// Mock do gateway MP (zero-trust: o webhook reconsulta o status real).
vi.mock('../services/mercadopago.service', () => ({
  mercadoPagoService: {
    getPaymentStatus: vi.fn(),
  },
}));

// asaas.service é importado pelo controller (webhookAsaas). Mock para evitar
// efeitos colaterais de import (env/axios) nos testes do webhook do MP.
vi.mock('../services/asaas.service', () => ({
  asaasService: { getPaymentStatus: vi.fn() },
}));

// env é mockado para tornar os testes de PROCESSAMENTO independentes do .env
// local. Por padrão, sem webhook secret → validação de assinatura desligada
// (fail-open em dev), isolando a lógica de processamento. Os testes de
// ASSINATURA (mais abaixo) sobrescrevem o secret para exercitar o fail-closed.
vi.mock('../../../config/env', () => ({
  env: { MERCADO_PAGO_WEBHOOK_SECRET: undefined },
}));

const mockedPrisma = vi.mocked(prisma, true);
const mockedMP = vi.mocked(mercadoPagoService, true);

// Fastify request/reply mínimos para exercitar o handler.
function makeReq(opts: { query?: any; body?: any; headers?: any } = {}) {
  return {
    query: opts.query ?? {},
    body: opts.body ?? {},
    headers: opts.headers ?? {},
    // Logger estruturado (Pino) mockado — o controller usa req.log.*.
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as any;
}

function makeReply() {
  const reply: any = {
    statusCode: 200,
    payload: undefined,
    code: vi.fn(function (this: any, c: number) {
      this.statusCode = c;
      return this;
    }),
    status: vi.fn(function (this: any, c: number) {
      this.statusCode = c;
      return this;
    }),
    send: vi.fn(function (this: any, p: any) {
      this.payload = p;
      return this;
    }),
  };
  return reply;
}

describe('PaymentController.webhookMercadoPago', () => {
  let controller: PaymentController;

  beforeEach(() => {
    vi.clearAllMocks();
    controller = new PaymentController();
  });

  it('should confirm booking + approve payment when the real status is APPROVED', async () => {
    mockedPrisma.payment.findFirst.mockResolvedValue({
      id: 'payment-id',
      tenant_id: 'tenant-1',
      booking_id: 'booking-id',
      status: 'PENDING',
      amount: 50,
      payment_method: 'PIX',
      tenant: { mp_access_token: 'TENANT-MP-TOKEN' },
      booking: {
        items: [
          {
            price_charged: 50,
            commission_rate_applied: 40,
            barber_profile_id: 'bp-1',
          },
        ],
      },
    } as any);
    mockedMP.getPaymentStatus.mockResolvedValue({
      id: 'mp-tx-123',
      status: 'APPROVED',
      rawStatus: 'approved',
    } as any);

    const req = makeReq({ query: { 'data.id': 'mp-tx-123', type: 'payment' } });
    const reply = makeReply();

    await controller.webhookMercadoPago(req, reply);

    // Zero-trust: reconsultou o status real com o token do tenant.
    expect(mockedMP.getPaymentStatus).toHaveBeenCalledWith('mp-tx-123', 'TENANT-MP-TOKEN');

    // Payment → APPROVED, Booking → CONFIRMED.
    expect(mockedPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'APPROVED' } })
    );
    expect(mockedPrisma.booking.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'CONFIRMED' } })
    );

    // LAN-A7: o webhook aprovado cria SOMENTE a Transaction INCOME (entrada de
    // caixa real). A comissão NÃO é registrada aqui — fonte única = CommissionLedger
    // no checkout (finalizeBooking). Ver a outra metade da prova em
    // checkout.service.spec.ts ("ledger commission").
    const types = mockedPrisma.transaction.create.mock.calls.map((c: any) => c[0].data.type);
    expect(types).toContain('INCOME');
    expect(types).not.toContain('COMMISSION_PAYMENT');

    expect(reply.payload).toEqual({ received: true });
  });

  it('LAN-A7: an APPROVED webhook creates exactly ONE Transaction (INCOME) and NO COMMISSION_PAYMENT', async () => {
    mockedPrisma.payment.findFirst.mockResolvedValue({
      id: 'payment-id',
      tenant_id: 'tenant-1',
      booking_id: 'booking-id',
      status: 'PENDING',
      amount: 50,
      payment_method: 'PIX',
      tenant: { mp_access_token: 'TENANT-MP-TOKEN' },
      // Mesmo com itens comissionáveis presentes, o webhook não deve gerar split.
      booking: {
        items: [
          { price_charged: 50, commission_rate_applied: 40, barber_profile_id: 'bp-1' },
        ],
      },
    } as any);
    mockedMP.getPaymentStatus.mockResolvedValue({
      id: 'mp-tx-123',
      status: 'APPROVED',
      rawStatus: 'approved',
    } as any);

    const req = makeReq({ query: { 'data.id': 'mp-tx-123', type: 'payment' } });
    const reply = makeReply();

    await controller.webhookMercadoPago(req, reply);

    // Exatamente UMA Transaction, do tipo INCOME. Nenhuma COMMISSION_PAYMENT.
    expect(mockedPrisma.transaction.create).toHaveBeenCalledTimes(1);
    const created = mockedPrisma.transaction.create.mock.calls.map((c: any) => c[0].data.type);
    expect(created).toEqual(['INCOME']);
    expect(created).not.toContain('COMMISSION_PAYMENT');

    // INCOME e confirmação do booking seguem intactos.
    expect(mockedPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'APPROVED' } })
    );
    expect(mockedPrisma.booking.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'CONFIRMED' } })
    );
  });

  it('should be idempotent: skip reprocessing when the Payment is already APPROVED', async () => {
    mockedPrisma.payment.findFirst.mockResolvedValue({
      id: 'payment-id',
      status: 'APPROVED',
      tenant: { mp_access_token: 'TENANT-MP-TOKEN' },
      booking: { items: [] },
    } as any);

    const req = makeReq({ query: { 'data.id': 'mp-tx-123' } });
    const reply = makeReply();

    await controller.webhookMercadoPago(req, reply);

    // Não reconsulta o gateway nem atualiza nada.
    expect(mockedMP.getPaymentStatus).not.toHaveBeenCalled();
    expect(mockedPrisma.payment.update).not.toHaveBeenCalled();
    expect(mockedPrisma.booking.update).not.toHaveBeenCalled();
    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
    expect(reply.payload).toMatchObject({ received: true, alreadyProcessed: true });
  });

  it('should return 200 ignored when no Payment matches the notification', async () => {
    mockedPrisma.payment.findFirst.mockResolvedValue(null as any);

    const req = makeReq({ query: { 'data.id': 'unknown-tx' } });
    const reply = makeReply();

    await controller.webhookMercadoPago(req, reply);

    expect(mockedMP.getPaymentStatus).not.toHaveBeenCalled();
    expect(reply.statusCode).toBe(200);
    expect(reply.payload).toMatchObject({ received: true, ignored: true });
  });

  it('should return 200 ignored when the notification carries no payment id', async () => {
    const req = makeReq({ query: {}, body: {} });
    const reply = makeReply();

    await controller.webhookMercadoPago(req, reply);

    expect(mockedPrisma.payment.findFirst).not.toHaveBeenCalled();
    expect(reply.statusCode).toBe(200);
    expect(reply.payload).toMatchObject({ received: true, ignored: true });
  });

  it('should extract the payment id from the JSON body (data.id)', async () => {
    mockedPrisma.payment.findFirst.mockResolvedValue(null as any);

    const req = makeReq({ body: { type: 'payment', data: { id: 'body-tx-999' } } });
    const reply = makeReply();

    await controller.webhookMercadoPago(req, reply);

    expect(mockedPrisma.payment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { gateway_transaction_id: 'body-tx-999' } })
    );
  });

  it('should refund payment + cancel booking when the real status is REFUNDED', async () => {
    mockedPrisma.payment.findFirst.mockResolvedValue({
      id: 'payment-id',
      tenant_id: 'tenant-1',
      booking_id: 'booking-id',
      status: 'PENDING',
      amount: 50,
      payment_method: 'PIX',
      tenant: { mp_access_token: 'TENANT-MP-TOKEN' },
      booking: { items: [] },
    } as any);
    mockedMP.getPaymentStatus.mockResolvedValue({
      id: 'mp-tx-123',
      status: 'REFUNDED',
      rawStatus: 'refunded',
    } as any);

    const req = makeReq({ query: { 'data.id': 'mp-tx-123' } });
    const reply = makeReply();

    await controller.webhookMercadoPago(req, reply);

    expect(mockedPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'REFUNDED' } })
    );
    expect(mockedPrisma.booking.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'CANCELLED' } })
    );
    expect(reply.payload).toEqual({ received: true });
  });
});

// SEC-2-1: validação de assinatura HMAC do webhook do Mercado Pago.
// Quando MERCADO_PAGO_WEBHOOK_SECRET está configurado, a política é fail-closed:
// assinatura ausente/inválida → 401 e NADA é tocado no banco.
describe('PaymentController.webhookMercadoPago — HMAC signature (SEC-2-1)', () => {
  let controller: PaymentController;
  const SECRET = 'test-webhook-secret';

  beforeEach(() => {
    vi.clearAllMocks();
    controller = new PaymentController();
    // Liga o fail-closed sobrescrevendo o mock de env deste arquivo.
    (env as any).MERCADO_PAGO_WEBHOOK_SECRET = SECRET;
  });

  // Restaura o padrão (secret desligado) para não vazar para outros describes.
  afterEach(() => {
    (env as any).MERCADO_PAGO_WEBHOOK_SECRET = undefined;
  });

  function signatureFor(dataId: string, requestId: string, ts: string): string {
    const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`;
    const v1 = crypto.createHmac('sha256', SECRET).update(manifest).digest('hex');
    return `ts=${ts},v1=${v1}`;
  }

  it('rejects (401) when the x-signature header is missing and does not touch the DB', async () => {
    const req = makeReq({ query: { 'data.id': 'mp-tx-123' } });
    const reply = makeReply();

    await controller.webhookMercadoPago(req, reply);

    expect(reply.statusCode).toBe(401);
    expect(mockedPrisma.payment.findFirst).not.toHaveBeenCalled();
    expect(mockedMP.getPaymentStatus).not.toHaveBeenCalled();
  });

  it('rejects (401) when the signature is present but does not match', async () => {
    const req = makeReq({
      query: { 'data.id': 'mp-tx-123' },
      headers: { 'x-signature': 'ts=123,v1=deadbeef', 'x-request-id': 'req-1' },
    });
    const reply = makeReply();

    await controller.webhookMercadoPago(req, reply);

    expect(reply.statusCode).toBe(401);
    expect(mockedPrisma.payment.findFirst).not.toHaveBeenCalled();
  });

  it('proceeds when the signature is valid', async () => {
    mockedPrisma.payment.findFirst.mockResolvedValue(null as any); // para no "not found"

    const ts = '1700000000';
    const req = makeReq({
      query: { 'data.id': 'mp-tx-123' },
      headers: {
        'x-signature': signatureFor('mp-tx-123', 'req-1', ts),
        'x-request-id': 'req-1',
      },
    });
    const reply = makeReply();

    await controller.webhookMercadoPago(req, reply);

    // Passou da validação de assinatura: chegou a consultar o banco.
    expect(mockedPrisma.payment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { gateway_transaction_id: 'mp-tx-123' } }),
    );
    expect(reply.statusCode).not.toBe(401);
  });
});

/**
 * Cobrança da MENSALIDADE da barbearia.
 *
 * O Asaas não emite webhook de assinatura, só de COBRANÇA: o evento que chega
 * quando a mensalidade vence é indistinguível de um pagamento de corte, exceto
 * pelo campo `subscription`. Sem o desvio, a mensalidade cairia na busca por
 * `Payment` (tabela de pagamento de corte), não acharia nada e seria descartada
 * como "not found" — a inadimplência passaria despercebida para sempre.
 */
describe('PaymentController.webhookAsaas — mensalidade do SaaS', () => {
  let controller: PaymentController;
  const repo = { findByGatewayTransactionId: vi.fn() } as any;

  const payloadMensalidade = (event: string) => ({
    event,
    payment: { id: 'pay-sub-1', subscription: 'sub-1' },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    controller = new PaymentController(repo);
    vi.mocked(prismaBase.tenant.findFirst).mockResolvedValue({ id: 'tenant-1' } as any);
  });

  it('mensalidade paga reativa a assinatura', async () => {
    vi.mocked(asaasService.getPaymentStatus).mockResolvedValue({ status: 'RECEIVED' } as any);
    const reply = makeReply();

    await controller.webhookAsaas(makeReq({ body: payloadMensalidade('PAYMENT_RECEIVED') }), reply);

    expect(subscriptionService.markPaid).toHaveBeenCalledWith('tenant-1');
    expect(reply.statusCode).toBe(200);
  });

  it('mensalidade vencida inicia a carência', async () => {
    vi.mocked(asaasService.getPaymentStatus).mockResolvedValue({ status: 'OVERDUE' } as any);
    const reply = makeReply();

    await controller.webhookAsaas(makeReq({ body: payloadMensalidade('PAYMENT_OVERDUE') }), reply);

    expect(subscriptionService.markOverdue).toHaveBeenCalledWith('tenant-1');
  });

  it('NUNCA confia no payload: quem decide é a consulta ao Asaas', async () => {
    // Esta rota é pública e sem assinatura criptográfica. Um POST forjado
    // dizendo "PAYMENT_RECEIVED" reativaria uma barbearia suspensa de graça.
    vi.mocked(asaasService.getPaymentStatus).mockResolvedValue({ status: 'OVERDUE' } as any);
    const reply = makeReply();

    await controller.webhookAsaas(makeReq({ body: payloadMensalidade('PAYMENT_RECEIVED') }), reply);

    expect(subscriptionService.markPaid).not.toHaveBeenCalled();
    expect(subscriptionService.markOverdue).toHaveBeenCalledWith('tenant-1');
  });

  it('NÃO busca na tabela de pagamentos de corte', async () => {
    vi.mocked(asaasService.getPaymentStatus).mockResolvedValue({ status: 'RECEIVED' } as any);

    await controller.webhookAsaas(makeReq({ body: payloadMensalidade('PAYMENT_RECEIVED') }), makeReply());

    expect(repo.findByGatewayTransactionId).not.toHaveBeenCalled();
  });

  it('assinatura de outra conta é ignorada com 200, não com erro', async () => {
    // Um 4xx faria o Asaas reenviar em loop eterno por algo que não é nosso.
    vi.mocked(prismaBase.tenant.findFirst).mockResolvedValue(null as any);
    const reply = makeReply();

    await controller.webhookAsaas(makeReq({ body: payloadMensalidade('PAYMENT_OVERDUE') }), reply);

    expect(reply.statusCode).toBe(200);
    expect(reply.payload).toMatchObject({ ignored: true });
    expect(subscriptionService.markOverdue).not.toHaveBeenCalled();
  });

  it('gateway fora devolve 500 para o Asaas reenviar', async () => {
    // Engolir o erro com 200 perderia a inadimplência em definitivo.
    vi.mocked(asaasService.getPaymentStatus).mockRejectedValue(new Error('timeout'));
    const reply = makeReply();

    await controller.webhookAsaas(makeReq({ body: payloadMensalidade('PAYMENT_OVERDUE') }), reply);

    expect(reply.statusCode).toBe(500);
    expect(subscriptionService.markOverdue).not.toHaveBeenCalled();
  });

  it('status intermediário não mexe na assinatura', async () => {
    vi.mocked(asaasService.getPaymentStatus).mockResolvedValue({ status: 'PENDING' } as any);

    await controller.webhookAsaas(makeReq({ body: payloadMensalidade('PAYMENT_CREATED') }), makeReply());

    expect(subscriptionService.markPaid).not.toHaveBeenCalled();
    expect(subscriptionService.markOverdue).not.toHaveBeenCalled();
  });

  it('pagamento de CORTE continua indo para o fluxo antigo', async () => {
    // Sem `subscription` no payload, nada muda: o desvio não pode capturar
    // pagamento de cliente final.
    repo.findByGatewayTransactionId.mockResolvedValue(null);
    const reply = makeReply();

    await controller.webhookAsaas(
      makeReq({ body: { event: 'PAYMENT_RECEIVED', payment: { id: 'pay-corte' } } }),
      reply,
    );

    expect(repo.findByGatewayTransactionId).toHaveBeenCalledWith('pay-corte');
    expect(subscriptionService.markPaid).not.toHaveBeenCalled();
  });
});
