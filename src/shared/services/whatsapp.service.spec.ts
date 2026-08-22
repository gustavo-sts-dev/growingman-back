import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { env } from '../../config/env';
import { WhatsappService } from './whatsapp.service';

const STATUS_URL = 'https://api.z-api.io/instances/inst/token/tok/status';
const ZAPI_URL = 'https://api.z-api.io/instances/inst/token/tok/send-text';
const UAZAPI_URL = 'https://uaz.example.com/send/text';

/** Resposta mínima que o serviço consome (`ok` e `json()`). */
const resposta = (ok: boolean, body: unknown = {}) =>
  ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;

/** `GET /status` da Z-API. */
const status = (connected: boolean) => resposta(true, { connected, session: connected });

describe('WhatsappService.sendText', () => {
  const original = { ...env };
  let service: WhatsappService;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    env.ZAPI_INSTANCE_ID = 'inst';
    env.ZAPI_TOKEN = 'tok';
    env.ZAPI_CLIENT_TOKEN = 'client';
    env.UAZAPI_BASE_URL = 'https://uaz.example.com';
    env.UAZAPI_TOKEN = 'uaz-token';

    // Instância nova por teste: o cache de status não pode vazar entre eles.
    service = new WhatsappService();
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

  const urls = () => fetchMock.mock.calls.map((c) => c[0]);

  it('usa a Z-API quando ela está conectada', async () => {
    fetchMock.mockResolvedValueOnce(status(true)).mockResolvedValueOnce(resposta(true));

    expect(await service.sendText('11999999999', 'oi')).toBe(true);
    expect(urls()).toEqual([STATUS_URL, ZAPI_URL]);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // REGRESSÃO — o defeito que tornava o fallback inútil.
  // ───────────────────────────────────────────────────────────────────────────
  it('não manda para a Z-API DESCONECTADA, mesmo que ela responda 200', async () => {
    // Verificado contra a Z-API real: com a instância caída, `send-text`
    // devolve 200 com zaapId/messageId — ela apenas ENFILEIRA. Decidir pelo
    // status HTTP fazia o envio parecer bem-sucedido, a reserva nunca entrava
    // e a mensagem sumia em silêncio.
    fetchMock.mockResolvedValueOnce(status(false)).mockResolvedValueOnce(resposta(true));

    expect(await service.sendText('11999999999', 'oi')).toBe(true);
    expect(urls()).toEqual([STATUS_URL, UAZAPI_URL]);
    expect(urls()).not.toContain(ZAPI_URL);
  });

  it('trata sondagem de status que falha como fora do ar', async () => {
    // Sem resposta não dá para afirmar que está no ar. Errar para o lado da
    // reserva custa uma mensagem duplicada; errar para o outro custa a mensagem.
    fetchMock
      .mockRejectedValueOnce(new Error('TimeoutError'))
      .mockResolvedValueOnce(resposta(true));

    expect(await service.sendText('11999999999', 'oi')).toBe(true);
    expect(urls()).toEqual([STATUS_URL, UAZAPI_URL]);
  });

  it('reaproveita o status entre envios seguidos (uma sondagem só)', async () => {
    fetchMock
      .mockResolvedValueOnce(status(true))
      .mockResolvedValueOnce(resposta(true))
      .mockResolvedValueOnce(resposta(true));

    await service.sendText('11999999999', 'um');
    await service.sendText('11999999999', 'dois');

    expect(urls()).toEqual([STATUS_URL, ZAPI_URL, ZAPI_URL]);
  });

  it('cai para a uazapi quando a Z-API está conectada mas o envio dá erro', async () => {
    fetchMock
      .mockResolvedValueOnce(status(true))
      .mockResolvedValueOnce(resposta(false, { error: 'rate limited' }))
      .mockResolvedValueOnce(resposta(true));

    expect(await service.sendText('11999999999', 'oi')).toBe(true);
    expect(urls()).toEqual([STATUS_URL, ZAPI_URL, UAZAPI_URL]);
  });

  it('vai direto na uazapi quando a Z-API não está configurada', async () => {
    env.ZAPI_TOKEN = undefined;
    fetchMock.mockResolvedValueOnce(resposta(true));

    expect(await service.sendText('11999999999', 'oi')).toBe(true);
    expect(urls()).toEqual([UAZAPI_URL]);
  });

  it('sem reserva configurada, não gasta ida e volta sondando o status', async () => {
    // A sondagem existe para DECIDIR entre provedores. Sem para onde ir, o
    // envio aconteceria de qualquer jeito — só somaria latência.
    env.UAZAPI_TOKEN = undefined;
    fetchMock.mockResolvedValueOnce(resposta(true));

    expect(await service.sendText('11999999999', 'oi')).toBe(true);
    expect(urls()).toEqual([ZAPI_URL]);
  });

  it('envia no contrato da uazapi: header `token` e campos number/text', async () => {
    env.ZAPI_TOKEN = undefined;
    fetchMock.mockResolvedValueOnce(resposta(true));

    await service.sendText('11999999999', 'oi');

    const init = fetchMock.mock.calls[0][1];
    expect(init.headers.token).toBe('uaz-token');
    expect(JSON.parse(init.body)).toEqual({ number: '5511999999999', text: 'oi' });
  });

  it('retorna false quando os dois provedores falham', async () => {
    fetchMock
      .mockResolvedValueOnce(status(true))
      .mockResolvedValueOnce(resposta(false))
      .mockResolvedValueOnce(resposta(false));

    expect(await service.sendText('11999999999', 'oi')).toBe(false);
    expect(urls()).toEqual([STATUS_URL, ZAPI_URL, UAZAPI_URL]);
  });

  it('não chama rede quando nenhum provedor está configurado', async () => {
    env.ZAPI_TOKEN = undefined;
    env.UAZAPI_TOKEN = undefined;

    expect(await service.sendText('11999999999', 'oi')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
