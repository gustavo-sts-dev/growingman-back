import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import { PaymentController } from './payment.controller';
import { prisma } from '../../../shared/plugins/prisma';
import { mercadoPagoService } from '../services/mercadopago.service';
import { env } from '../../../config/env';

// Mock do Prisma. $transaction executa o callback com um "tx" que reusa os
// mesmos mocks (payment/booking/transaction) — suficiente para asserções.
vi.mock('../../../shared/plugins/prisma', () => {
  const payment = { findFirst: vi.fn(), update: vi.fn() };
  const booking = { update: vi.fn() };
  const transaction = { create: vi.fn() };
  return {
    prisma: {
      payment,
      booking,
      transaction,
      $transaction: vi.fn(async (cb: any) => cb({ payment, booking, transaction })),
    },
  };
});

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
