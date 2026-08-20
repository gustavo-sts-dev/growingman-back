import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../../config/env';
import { AsaasService } from './asaas.service';

describe('AsaasService', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    (env as { ASAAS_ENVIRONMENT: 'sandbox' | 'production' }).ASAAS_ENVIRONMENT = 'sandbox';
    (env as { ASAAS_API_KEY: string }).ASAAS_API_KEY = 'sandbox-key';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('usa o host oficial api-sandbox e não envia telefone placeholder', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'cus_1', name: 'Dono', cpfCnpj: '52998224725' }),
    });

    await new AsaasService().createCustomer(
      'Dono',
      '00000000000',
      'dono@example.com',
      '52998224725',
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api-sandbox.asaas.com/v3/customers');
    expect(JSON.parse(options.body)).toEqual({
      name: 'Dono',
      email: 'dono@example.com',
      cpfCnpj: '52998224725',
    });
    expect(options.headers).toMatchObject({
      access_token: 'sandbox-key',
      Accept: 'application/json',
      'User-Agent': 'Growingman/1.0',
    });
  });

  it('consulta o QR Code sem body', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ encodedImage: 'base64', payload: 'pix' }),
    });

    await new AsaasService().getPixQrCode('pay_1');

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api-sandbox.asaas.com/v3/payments/pay_1/pixQrCode');
    expect(options.method).toBe('GET');
    expect(options).not.toHaveProperty('body');
  });
});
