import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { env } from '../../config/env';
import { whatsappService } from './whatsapp.service';

const ZAPI_URL = 'https://api.z-api.io/instances/inst/token/tok/send-text';
const UAZAPI_URL = 'https://uaz.example.com/send/text';

/** Resposta mínima que o serviço consome (`ok` e, no erro, `json()`). */
const resposta = (ok: boolean, body: unknown = {}) =>
  ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;

describe('whatsappService.sendText', () => {
  const original = { ...env };
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    env.ZAPI_INSTANCE_ID = 'inst';
    env.ZAPI_TOKEN = 'tok';
    env.ZAPI_CLIENT_TOKEN = 'client';
    env.UAZAPI_BASE_URL = 'https://uaz.example.com';
    env.UAZAPI_TOKEN = 'uaz-token';

    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    Object.assign(env, original);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('usa só a Z-API quando ela responde ok', async () => {
    fetchMock.mockResolvedValueOnce(resposta(true));

    expect(await whatsappService.sendText('11999999999', 'oi')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(ZAPI_URL);
  });

  it('cai para a uazapi quando a Z-API responde erro', async () => {
    fetchMock
      .mockResolvedValueOnce(resposta(false, { error: 'instance disconnected' }))
      .mockResolvedValueOnce(resposta(true));

    expect(await whatsappService.sendText('11999999999', 'oi')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe(UAZAPI_URL);
  });

  it('cai para a uazapi quando a Z-API estoura o tempo (fetch rejeita)', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('TimeoutError'))
      .mockResolvedValueOnce(resposta(true));

    expect(await whatsappService.sendText('11999999999', 'oi')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('vai direto na uazapi quando a Z-API não está configurada', async () => {
    env.ZAPI_TOKEN = undefined;
    fetchMock.mockResolvedValueOnce(resposta(true));

    expect(await whatsappService.sendText('11999999999', 'oi')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(UAZAPI_URL);
  });

  it('envia no contrato da uazapi: header `token` e campos number/text', async () => {
    env.ZAPI_TOKEN = undefined;
    fetchMock.mockResolvedValueOnce(resposta(true));

    await whatsappService.sendText('11999999999', 'oi');

    const init = fetchMock.mock.calls[0][1];
    expect(init.headers.token).toBe('uaz-token');
    expect(JSON.parse(init.body)).toEqual({ number: '5511999999999', text: 'oi' });
  });

  it('retorna false quando os dois provedores falham', async () => {
    fetchMock
      .mockResolvedValueOnce(resposta(false))
      .mockResolvedValueOnce(resposta(false));

    expect(await whatsappService.sendText('11999999999', 'oi')).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('não chama rede quando nenhum provedor está configurado', async () => {
    env.ZAPI_TOKEN = undefined;
    env.UAZAPI_TOKEN = undefined;

    expect(await whatsappService.sendText('11999999999', 'oi')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
