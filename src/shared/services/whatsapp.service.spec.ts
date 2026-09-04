import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { env } from '../../config/env';
import {
  WhatsappService,
  type LeitorCredenciaisTenant,
  type RemetenteUazapi,
} from './whatsapp.service';

const STATUS_URL = 'https://api.z-api.io/instances/inst/token/tok/status';
const ZAPI_URL = 'https://api.z-api.io/instances/inst/token/tok/send-text';
const UAZAPI_URL = 'https://uaz.example.com/send/text';

/** Resposta mínima que o serviço consome (`ok` e `json()`). */
const resposta = (ok: boolean, body: unknown = {}) =>
  ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;

/** `GET /status` da Z-API. */
const status = (connected: boolean) => resposta(true, { connected, session: connected });

/**
 * Ledger de mentira. Injetado em todo teste: sem ele o padrão é o de Prisma e a
 * suíte passaria a tentar escrever no banco a cada envio.
 */
const registrar = vi.fn(async () => {});
const ledgerFake = { registrar };

/** URLs chamadas, na ordem — é por elas que se lê qual provedor atendeu. */
const urlsDe = (mock: ReturnType<typeof vi.fn>) => mock.mock.calls.map((c) => c[0]);

describe('WhatsappService.sendFromSystem', () => {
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
    service = new WhatsappService(undefined, ledgerFake);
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

    expect(await service.sendFromSystem('11999999999', 'oi')).toBe(true);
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

    expect(await service.sendFromSystem('11999999999', 'oi')).toBe(true);
    expect(urls()).toEqual([STATUS_URL, UAZAPI_URL]);
    expect(urls()).not.toContain(ZAPI_URL);
  });

  it('trata sondagem de status que falha como fora do ar', async () => {
    // Sem resposta não dá para afirmar que está no ar. Errar para o lado da
    // reserva custa uma mensagem duplicada; errar para o outro custa a mensagem.
    fetchMock
      .mockRejectedValueOnce(new Error('TimeoutError'))
      .mockResolvedValueOnce(resposta(true));

    expect(await service.sendFromSystem('11999999999', 'oi')).toBe(true);
    expect(urls()).toEqual([STATUS_URL, UAZAPI_URL]);
  });

  it('reaproveita o status entre envios seguidos (uma sondagem só)', async () => {
    fetchMock
      .mockResolvedValueOnce(status(true))
      .mockResolvedValueOnce(resposta(true))
      .mockResolvedValueOnce(resposta(true));

    await service.sendFromSystem('11999999999', 'um');
    await service.sendFromSystem('11999999999', 'dois');

    expect(urls()).toEqual([STATUS_URL, ZAPI_URL, ZAPI_URL]);
  });

  it('cai para a uazapi quando a Z-API está conectada mas o envio dá erro', async () => {
    fetchMock
      .mockResolvedValueOnce(status(true))
      .mockResolvedValueOnce(resposta(false, { error: 'rate limited' }))
      .mockResolvedValueOnce(resposta(true));

    expect(await service.sendFromSystem('11999999999', 'oi')).toBe(true);
    expect(urls()).toEqual([STATUS_URL, ZAPI_URL, UAZAPI_URL]);
  });

  it('vai direto na uazapi quando a Z-API não está configurada', async () => {
    env.ZAPI_TOKEN = undefined;
    fetchMock.mockResolvedValueOnce(resposta(true));

    expect(await service.sendFromSystem('11999999999', 'oi')).toBe(true);
    expect(urls()).toEqual([UAZAPI_URL]);
  });

  it('sem reserva configurada, não gasta ida e volta sondando o status', async () => {
    // A sondagem existe para DECIDIR entre provedores. Sem para onde ir, o
    // envio aconteceria de qualquer jeito — só somaria latência.
    env.UAZAPI_TOKEN = undefined;
    fetchMock.mockResolvedValueOnce(resposta(true));

    expect(await service.sendFromSystem('11999999999', 'oi')).toBe(true);
    expect(urls()).toEqual([ZAPI_URL]);
  });

  it('envia no contrato da uazapi: header `token` e campos number/text', async () => {
    env.ZAPI_TOKEN = undefined;
    fetchMock.mockResolvedValueOnce(resposta(true));

    await service.sendFromSystem('11999999999', 'oi');

    const init = fetchMock.mock.calls[0][1];
    expect(init.headers.token).toBe('uaz-token');
    expect(JSON.parse(init.body)).toEqual({ number: '5511999999999', text: 'oi' });
  });

  it('retorna false quando os dois provedores falham', async () => {
    fetchMock
      .mockResolvedValueOnce(status(true))
      .mockResolvedValueOnce(resposta(false))
      .mockResolvedValueOnce(resposta(false));

    expect(await service.sendFromSystem('11999999999', 'oi')).toBe(false);
    expect(urls()).toEqual([STATUS_URL, ZAPI_URL, UAZAPI_URL]);
  });

  it('não chama rede quando nenhum provedor está configurado', async () => {
    env.ZAPI_TOKEN = undefined;
    env.UAZAPI_TOKEN = undefined;

    expect(await service.sendFromSystem('11999999999', 'oi')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('baseUrlDosTenants', () => {
  const original = { ...env };
  afterEach(() => Object.assign(env, original));

  it('cai para o servidor do sistema quando não há servidor separado', async () => {
    env.UAZAPI_BASE_URL = 'https://sistema.example.com';
    env.UAZAPI_TENANT_BASE_URL = undefined;
    const { baseUrlDosTenants } = await import('./uazapi-admin.service');
    expect(baseUrlDosTenants()).toBe('https://sistema.example.com');
  });

  it('usa o servidor das barbearias quando configurado', async () => {
    env.UAZAPI_BASE_URL = 'https://sistema.example.com';
    env.UAZAPI_TENANT_BASE_URL = 'https://lite.example.com/';
    const { baseUrlDosTenants } = await import('./uazapi-admin.service');
    // Barra final aparada: o caminho é concatenado direto.
    expect(baseUrlDosTenants()).toBe('https://lite.example.com');
  });
});

describe('WhatsappService.sendFromTenant', () => {
  const original = { ...env };
  let fetchMock: ReturnType<typeof vi.fn>;

  /** Leitor de mentira: não toca no banco nem decifra nada. */
  const leitorCom = (remetente: RemetenteUazapi | null): LeitorCredenciaisTenant => ({
    paraTenant: async () => remetente,
  });

  const DA_BARBEARIA: RemetenteUazapi = {
    baseUrl: 'https://uaz.example.com',
    token: 'token-da-barbearia',
  };

  beforeEach(() => {
    env.ZAPI_INSTANCE_ID = 'inst';
    env.ZAPI_TOKEN = 'tok';
    env.ZAPI_CLIENT_TOKEN = 'client';
    env.UAZAPI_BASE_URL = 'https://uaz.example.com';
    env.UAZAPI_TOKEN = 'token-do-sistema';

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

  /** Token enviado no header da n-ésima chamada — é ele que diz de QUAL número saiu. */
  const tokenDaChamada = (i: number) =>
    (fetchMock.mock.calls[i]?.[1] as RequestInit | undefined)?.headers as
      | Record<string, string>
      | undefined;

  it('usa o número da barbearia quando ela tem instância conectada', async () => {
    const service = new WhatsappService(leitorCom(DA_BARBEARIA), ledgerFake);
    fetchMock.mockResolvedValueOnce(resposta(true));

    expect(await service.sendFromTenant('t1', '11999999999', 'oi', 'UTILITY')).toBe(true);

    // Uma chamada só: não passa pela Z-API do sistema nem sonda status.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(UAZAPI_URL);
    expect(tokenDaChamada(0)?.token).toBe('token-da-barbearia');
  });

  it('sem instância própria, sai pelo número do sistema', async () => {
    const service = new WhatsappService(leitorCom(null), ledgerFake);
    fetchMock.mockResolvedValueOnce(status(true)).mockResolvedValueOnce(resposta(true));

    expect(await service.sendFromTenant('t1', '11999999999', 'oi', 'UTILITY')).toBe(true);
    expect(urlsDe(fetchMock)).toEqual([STATUS_URL, ZAPI_URL]);
  });

  it('instância da barbearia fora do ar cai para o número do sistema', async () => {
    // O lembrete importa mais que o remetente: cliente faltando por não ter sido
    // avisado é pior que aviso vindo de um número que ele não reconhece.
    const service = new WhatsappService(leitorCom(DA_BARBEARIA), ledgerFake);
    fetchMock
      .mockResolvedValueOnce(resposta(false, { error: 'disconnected' }))
      .mockResolvedValueOnce(status(true))
      .mockResolvedValueOnce(resposta(true));

    expect(await service.sendFromTenant('t1', '11999999999', 'oi', 'UTILITY')).toBe(true);
    expect(tokenDaChamada(0)?.token).toBe('token-da-barbearia');
    expect(urlsDe(fetchMock)).toEqual([UAZAPI_URL, STATUS_URL, ZAPI_URL]);
  });

  it('falha ao ler a credencial não engole a mensagem', async () => {
    // Ex.: ENCRYPTION_KEY trocada e o decrypt estoura. O lembrete ainda tem que sair.
    const service = new WhatsappService({
      paraTenant: async () => {
        throw new Error('decrypt falhou');
      },
    }, ledgerFake);
    fetchMock.mockResolvedValueOnce(status(true)).mockResolvedValueOnce(resposta(true));

    expect(await service.sendFromTenant('t1', '11999999999', 'oi', 'UTILITY')).toBe(true);
    expect(urlsDe(fetchMock)).toEqual([STATUS_URL, ZAPI_URL]);
  });

  it('barbearia em OUTRO servidor: envia para lá, o sistema continua no dele', async () => {
    // O token da instância só vale no servidor onde ela foi criada. Se o envio
    // da barbearia fosse para UAZAPI_BASE_URL com o token do servidor de
    // tenants, daria "Invalid token." e o lembrete cairia no número do sistema
    // toda vez — funcionando o suficiente para ninguém notar que quebrou.
    env.UAZAPI_TENANT_BASE_URL = 'https://lite.example.com';

    const service = new WhatsappService({
      paraTenant: async () => ({
        baseUrl: 'https://lite.example.com',
        token: 'token-da-barbearia',
      }),
    }, ledgerFake);
    fetchMock.mockResolvedValueOnce(resposta(true));

    await service.sendFromTenant('t1', '11999999999', 'oi', 'UTILITY');
    expect(fetchMock.mock.calls[0][0]).toBe('https://lite.example.com/send/text');

    // E o sistema segue no endereço dele.
    fetchMock.mockResolvedValueOnce(status(true)).mockResolvedValueOnce(resposta(true));
    await service.sendFromSystem('11999999999', 'oi');
    expect(fetchMock.mock.calls[2][0]).toBe(ZAPI_URL);
  });

  it('normaliza o telefone também no caminho da barbearia', async () => {
    const service = new WhatsappService(leitorCom(DA_BARBEARIA), ledgerFake);
    fetchMock.mockResolvedValueOnce(resposta(true));

    await service.sendFromTenant('t1', '(11) 99999-9999', 'oi', 'UTILITY');

    const corpo = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(corpo.number).toBe('5511999999999');
  });
});

describe('registro no ledger', () => {
  const original = { ...env };
  let fetchMock: ReturnType<typeof vi.fn>;

  const DA_BARBEARIA = { baseUrl: 'https://uaz.example.com', token: 'token-da-barbearia' };
  const leitorCom = (r: typeof DA_BARBEARIA | null) => ({ paraTenant: async () => r });

  beforeEach(() => {
    env.ZAPI_INSTANCE_ID = 'inst';
    env.ZAPI_TOKEN = 'tok';
    env.ZAPI_CLIENT_TOKEN = 'client';
    env.UAZAPI_BASE_URL = 'https://uaz.example.com';
    env.UAZAPI_TOKEN = 'token-do-sistema';
    registrar.mockClear();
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

  it('envio pela barbearia grava origem TENANT', async () => {
    const service = new WhatsappService(leitorCom(DA_BARBEARIA), ledgerFake);
    fetchMock.mockResolvedValueOnce(resposta(true));

    await service.sendFromTenant('t1', '11999999999', 'oi', 'UTILITY');

    expect(registrar).toHaveBeenCalledTimes(1);
    expect(registrar).toHaveBeenCalledWith({
      tenantId: 't1',
      categoria: 'UTILITY',
      origem: 'TENANT',
      enviada: true,
    });
  });

  it('fallback grava UMA linha, com origem SYSTEM', async () => {
    // O ponto do teste: a mensagem é uma só. Duas linhas inflariam o volume
    // medido justamente nas barbearias com instância instável — e origem TENANT
    // esconderia quem está caindo, que é o que se quer enxergar.
    const service = new WhatsappService(leitorCom(DA_BARBEARIA), ledgerFake);
    fetchMock
      .mockResolvedValueOnce(resposta(false, { error: 'disconnected' }))
      .mockResolvedValueOnce(status(true))
      .mockResolvedValueOnce(resposta(true));

    await service.sendFromTenant('t1', '11999999999', 'oi', 'UTILITY');

    expect(registrar).toHaveBeenCalledTimes(1);
    expect(registrar).toHaveBeenCalledWith(
      expect.objectContaining({ origem: 'SYSTEM', enviada: true }),
    );
  });

  it('grava também o envio que FALHOU — volume que não saiu é o dado mais útil', async () => {
    const service = new WhatsappService(leitorCom(null), ledgerFake);
    env.ZAPI_TOKEN = undefined;
    fetchMock.mockResolvedValueOnce(resposta(false, { error: 'nope' }));

    await service.sendFromTenant('t1', '11999999999', 'oi', 'MARKETING');

    expect(registrar).toHaveBeenCalledWith(
      expect.objectContaining({ categoria: 'MARKETING', enviada: false }),
    );
  });

  it('falha do ledger NÃO derruba o envio', async () => {
    // Ledger existe para medir; virar motivo de lembrete não entregue inverteria
    // a prioridade.
    registrar.mockRejectedValueOnce(new Error('banco fora do ar'));
    const service = new WhatsappService(leitorCom(DA_BARBEARIA), ledgerFake);
    fetchMock.mockResolvedValueOnce(resposta(true));

    await expect(
      service.sendFromTenant('t1', '11999999999', 'oi', 'UTILITY'),
    ).resolves.toBe(true);
  });

  it('sendFromSystem sem tenant não grava — linha sem dono não mede nada', async () => {
    const service = new WhatsappService(undefined, ledgerFake);
    fetchMock.mockResolvedValueOnce(status(true)).mockResolvedValueOnce(resposta(true));

    await service.sendFromSystem('11999999999', 'oi');

    expect(registrar).not.toHaveBeenCalled();
  });

  it('sendFromSystem com tenant atribui o volume à barbearia (caso do PIN)', async () => {
    const service = new WhatsappService(undefined, ledgerFake);
    fetchMock.mockResolvedValueOnce(status(true)).mockResolvedValueOnce(resposta(true));

    await service.sendFromSystem('11999999999', 'oi', { tenantId: 't1', categoria: 'UTILITY' });

    expect(registrar).toHaveBeenCalledWith({
      tenantId: 't1',
      categoria: 'UTILITY',
      origem: 'SYSTEM',
      enviada: true,
    });
  });
});

describe('LeitorCredenciaisPrisma — trava de cobrança no envio', () => {
  const original = { ...env };

  beforeEach(() => {
    env.UAZAPI_BASE_URL = 'https://uaz.example.com';
    env.UAZAPI_TENANT_BASE_URL = undefined;
  });
  afterEach(() => {
    Object.assign(env, original);
    vi.resetModules();
  });

  /** Monta o leitor com um tenant de mentira, sem tocar no banco. */
  async function leitorCom(tenant: Record<string, unknown> | null) {
    vi.resetModules();
    vi.doMock('../plugins/prisma', () => ({
      prismaBase: { tenant: { findUnique: async () => tenant } },
    }));
    const { LeitorCredenciaisPrisma } = await import('./whatsapp.service');
    return new LeitorCredenciaisPrisma();
  }

  it('add-on LIGADO devolve as credenciais da barbearia', async () => {
    const { encrypt } = await import('../utils/crypto');
    const leitor = await leitorCom({
      wa_instance_token: encrypt('token-da-barbearia'),
      wa_addon_enabled: true,
    });

    await expect(leitor.paraTenant('t1')).resolves.toMatchObject({
      token: 'token-da-barbearia',
    });
  });

  it('add-on DESLIGADO devolve null — as mensagens voltam ao número do sistema', async () => {
    // A trava vale no ENVIO, não só na tela de conectar: parar de pagar reverte
    // sozinho, sem ninguém precisar desconectar a instância na mão.
    const { encrypt } = await import('../utils/crypto');
    const leitor = await leitorCom({
      wa_instance_token: encrypt('token-da-barbearia'),
      wa_addon_enabled: false,
    });

    await expect(leitor.paraTenant('t1')).resolves.toBeNull();
  });
});
