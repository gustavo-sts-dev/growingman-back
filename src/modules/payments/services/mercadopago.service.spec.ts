import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MercadoPagoService } from './mercadopago.service';

// Helper: monta um Response-like para o fetch mockado (só o que o service usa: ok + json()).
function mockResponse(ok: boolean, body: unknown) {
  return {
    ok,
    json: async () => body,
  } as unknown as Response;
}

const ACCESS_TOKEN = 'TEST-tenant-access-token';

describe('MercadoPagoService', () => {
  let service: MercadoPagoService;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    service = new MercadoPagoService();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  describe('createPixPayment', () => {
    it('should map qr_code_base64→encodedImage and qr_code→payload on success', async () => {
      fetchMock.mockResolvedValue(
        mockResponse(true, {
          id: 123456789,
          status: 'pending',
          point_of_interaction: {
            transaction_data: {
              qr_code_base64: 'BASE64_QR_IMAGE',
              qr_code: '00020126PIX-COPIA-E-COLA',
            },
          },
        }),
      );

      const result = await service.createPixPayment({
        accessToken: ACCESS_TOKEN,
        value: 50,
        description: 'Corte de cabelo',
        payerEmail: 'cliente@example.com',
        externalReference: 'booking-1',
      });

      expect(result).toEqual({
        encodedImage: 'BASE64_QR_IMAGE',
        payload: '00020126PIX-COPIA-E-COLA',
        transactionId: '123456789',
      });

      // Confere a chamada: endpoint, método, auth com o token do tenant e body.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, options] = fetchMock.mock.calls[0];
      expect(url).toContain('/v1/payments');
      expect(options.method).toBe('POST');
      expect(options.headers.Authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
      expect(options.headers['X-Idempotency-Key']).toBeTruthy();
      const sentBody = JSON.parse(options.body);
      expect(sentBody.payment_method_id).toBe('pix');
      expect(sentBody.transaction_amount).toBe(50);
      expect(sentBody.external_reference).toBe('booking-1');
      expect(sentBody.payer.email).toBe('cliente@example.com');
    });

    it('should throw AppError 400 when the MP API returns an error', async () => {
      fetchMock.mockResolvedValue(
        mockResponse(false, { message: 'invalid access token' }),
      );

      await expect(
        service.createPixPayment({
          accessToken: ACCESS_TOKEN,
          value: 50,
          description: 'Corte',
        }),
      ).rejects.toMatchObject({ statusCode: 400, message: 'invalid access token' });
    });

    it('should throw AppError 502 when the QR data is missing from the response', async () => {
      fetchMock.mockResolvedValue(
        mockResponse(true, { id: 1, point_of_interaction: { transaction_data: {} } }),
      );

      await expect(
        service.createPixPayment({
          accessToken: ACCESS_TOKEN,
          value: 50,
          description: 'Corte',
        }),
      ).rejects.toMatchObject({ statusCode: 502 });
    });

    it('should throw AppError 500 when the tenant access token is missing', async () => {
      await expect(
        service.createPixPayment({
          accessToken: '',
          value: 50,
          description: 'Corte',
        }),
      ).rejects.toMatchObject({ statusCode: 500 });

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('getPaymentStatus', () => {
    it('should return the normalized status on success (approved→APPROVED)', async () => {
      fetchMock.mockResolvedValue(
        mockResponse(true, { id: 987654321, status: 'approved' }),
      );

      const result = await service.getPaymentStatus('987654321', ACCESS_TOKEN);

      expect(result).toEqual({
        id: '987654321',
        status: 'APPROVED',
        rawStatus: 'approved',
      });

      const [url, options] = fetchMock.mock.calls[0];
      expect(url).toContain('/v1/payments/987654321');
      expect(options.method).toBe('GET');
      expect(options.headers.Authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    });

    it('should normalize a pending status (in_process→PENDING)', async () => {
      fetchMock.mockResolvedValue(
        mockResponse(true, { id: 1, status: 'in_process' }),
      );

      const result = await service.getPaymentStatus('1', ACCESS_TOKEN);
      expect(result.status).toBe('PENDING');
    });

    it('should throw AppError 404 when the payment is not found', async () => {
      fetchMock.mockResolvedValue(
        mockResponse(false, { message: 'payment not found' }),
      );

      await expect(
        service.getPaymentStatus('does-not-exist', ACCESS_TOKEN),
      ).rejects.toMatchObject({ statusCode: 404 });
    });
  });

  describe('createCreditCheckoutPreference', () => {
    it('returns the hosted credit checkout URL and keeps card data out of the app', async () => {
      fetchMock.mockResolvedValue(mockResponse(true, {
        id: 'pref-123',
        init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-123',
      }));

      const result = await service.createCreditCheckoutPreference({
        accessToken: ACCESS_TOKEN,
        value: 85.5,
        description: 'Atendimento Corte',
        payerEmail: 'cliente@example.com',
        externalReference: 'booking-1',
        notificationUrl: 'https://api.example.com/api/webhooks/mercadopago?bookingId=booking-1',
      });

      expect(result).toEqual({
        preferenceId: 'pref-123',
        checkoutUrl: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-123',
      });
      const [url, options] = fetchMock.mock.calls[0];
      expect(url).toContain('/checkout/preferences');
      const body = JSON.parse(options.body);
      expect(body.items[0]).toMatchObject({ quantity: 1, unit_price: 85.5, currency_id: 'BRL' });
      expect(body.external_reference).toBe('booking-1');
      expect(body.notification_url).toContain('bookingId=booking-1');
      expect(body.payment_methods.excluded_payment_types).toContainEqual({ id: 'bank_transfer' });
    });
  });
});
