import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../../shared/plugins/prisma';
import { bookingRepository } from '../repositories/booking.repository';
import { mercadoPagoService } from '../../payments/services/mercadopago.service';
import { PaymentRequestService } from './payment-request.service';

vi.mock('../../../shared/plugins/prisma', () => {
  const tx = {
    booking: { update: vi.fn() },
    bookingItem: { updateMany: vi.fn() },
    payment: { create: vi.fn() },
  };
  return {
    prisma: {
      booking: { findFirst: vi.fn() },
      $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
      __tx: tx,
    },
  };
});

vi.mock('../repositories/booking.repository', () => ({
  bookingRepository: { getTenantMpAccessToken: vi.fn() },
}));

vi.mock('../../payments/services/mercadopago.service', () => ({
  mercadoPagoService: {
    createPixPayment: vi.fn(),
    createCreditCheckoutPreference: vi.fn(),
  },
}));

const service = new PaymentRequestService();
const actor = { userId: 'barber-user', tenantId: 'tenant-1', role: 'TENANT_ADMIN' };
const booking = {
  id: 'booking-1',
  tenant_id: 'tenant-1',
  status: 'CONFIRMED',
  client: { name: 'Ana', email: 'ana@example.com', phone: '11999999999' },
  items: [{
    catalog_item: { name: 'Corte' },
    barber_profile: { user_id: 'barber-user' },
  }],
  payments: [],
};

describe('PaymentRequestService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('creates a PIX request using the final amount and persists reconciliation data', async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(booking as never);
    vi.mocked(bookingRepository.getTenantMpAccessToken).mockResolvedValue('token');
    vi.mocked(mercadoPagoService.createPixPayment).mockResolvedValue({
      transactionId: 'mp-1', encodedImage: 'base64', payload: 'pix-code',
    });
    const tx = (prisma as unknown as { __tx: { payment: { create: ReturnType<typeof vi.fn> } } }).__tx;
    tx.payment.create.mockResolvedValue({
      id: 'payment-1', payment_method: 'PIX', amount: 65,
      checkout_url: null, pix_payload: 'pix-code', pix_qr_base64: 'base64',
    });

    const result = await service.create('booking-1', { method: 'PIX', amount: 65 }, actor);

    expect(mercadoPagoService.createPixPayment).toHaveBeenCalledWith(expect.objectContaining({ value: 65, externalReference: 'booking-1' }));
    expect(result).toMatchObject({ method: 'PIX', amount: 65, pixPayload: 'pix-code' });
    expect(tx.payment.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ gateway_transaction_id: 'mp-1', payment_method: 'PIX', amount: 65 }),
    }));
  });

  it('rejects a barber charging another barber appointment', async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue({
      ...booking,
      items: [{ ...booking.items[0], barber_profile: { user_id: 'another-barber' } }],
    } as never);

    await expect(service.create('booking-1', { method: 'PIX', amount: 65 }, { ...actor, role: 'BARBER' }))
      .rejects.toMatchObject({ statusCode: 403 });
    expect(mercadoPagoService.createPixPayment).not.toHaveBeenCalled();
  });

  it('returns an existing pending charge instead of creating a duplicate', async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue({
      ...booking,
      payments: [{
        id: 'payment-existing', payment_method: 'PIX', amount: 65,
        checkout_url: null, pix_payload: 'existing-code', pix_qr_base64: 'existing-base64',
      }],
    } as never);

    const result = await service.create('booking-1', { method: 'PIX', amount: 65 }, actor);
    expect(result.id).toBe('payment-existing');
    expect(mercadoPagoService.createPixPayment).not.toHaveBeenCalled();
  });

  it('rejects a second pending charge with another method or amount', async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue({
      ...booking,
      payments: [{
        id: 'payment-existing', payment_method: 'PIX', amount: 65,
        checkout_url: null, pix_payload: 'existing-code', pix_qr_base64: 'existing-base64',
      }],
    } as never);

    await expect(service.create('booking-1', { method: 'CREDIT_CARD', amount: 70 }, actor))
      .rejects.toMatchObject({ statusCode: 409, code: 'PAYMENT_ALREADY_PENDING' });
    expect(mercadoPagoService.createCreditCheckoutPreference).not.toHaveBeenCalled();
  });
});
