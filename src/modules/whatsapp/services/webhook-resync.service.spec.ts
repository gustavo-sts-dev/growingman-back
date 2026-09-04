import { describe, it, expect, vi, beforeEach } from 'vitest';

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));

vi.mock('../../../shared/plugins/prisma', () => ({
  prismaBase: { tenant: { findMany } },
}));

vi.mock('../../../config/env', () => ({
  env: {
    get PUBLIC_API_URL() { return process.env.__PUBLIC_URL; },
    get UAZAPI_WEBHOOK_SECRET() { return process.env.__WH_SECRET; },
    get UAZAPI_TENANT_WEBHOOK_SECRET() { return process.env.__WH_TENANT_SECRET; },
    get ENCRYPTION_KEY() { return 'chave-de-teste-qualquer'; },
  },
}));

import { WebhookResyncService } from './webhook-resync.service';
import { encrypt } from '../../../shared/utils/crypto';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function fakeUazapi(over: Record<string, unknown> = {}) {
  return {
    configurado: true,
    registrarWebhook: vi.fn(async () => {}),
    ...over,
  } as any;
}

function tenant(id: string, token = `token-${id}`) {
  return { id, slug: `slug-${id}`, wa_instance_token: encrypt(token) };
}

describe('WebhookResyncService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.__PUBLIC_URL = 'https://api.growingman.com';
    process.env.__WH_SECRET = 'segredo-novo-com-tamanho-suficiente';
    delete process.env.__WH_TENANT_SECRET;
    findMany.mockResolvedValue([]);
  });

  it('reaponta cada instância para a URL com o segredo ATUAL', async () => {
    // É o caso da rotação: o valor novo precisa chegar dentro da instância, que
    // é onde a URL antiga está gravada.
    findMany.mockResolvedValue([tenant('t1'), tenant('t2')]);
    const uazapi = fakeUazapi();

    const r = await new WebhookResyncService(uazapi).executar(log);

    expect(r).toMatchObject({ total: 2, ok: 2, falhas: 0 });
    const urls = uazapi.registrarWebhook.mock.calls.map((c: unknown[]) => c[1]);
    expect(new Set(urls)).toEqual(
      new Set(['https://api.growingman.com/api/webhooks/uazapi/segredo-novo-com-tamanho-suficiente']),
    );
  });

  it('manda o token DECIFRADO, não o que está no banco', async () => {
    findMany.mockResolvedValue([tenant('t1', 'token-em-claro')]);
    const uazapi = fakeUazapi();

    await new WebhookResyncService(uazapi).executar(log);

    expect(uazapi.registrarWebhook).toHaveBeenCalledWith(
      'token-em-claro',
      expect.any(String),
    );
  });

  it('SEM segredo configurado, aborta em vez de reapontar para URL quebrada', async () => {
    // Reconfigurar todas para uma URL inválida é pior que não fazer nada: desfaz
    // registros que estavam corretos.
    delete process.env.__WH_SECRET;
    findMany.mockResolvedValue([tenant('t1')]);
    const uazapi = fakeUazapi();

    const r = await new WebhookResyncService(uazapi).executar(log);

    expect(uazapi.registrarWebhook).not.toHaveBeenCalled();
    expect(r).toMatchObject({ total: 0, ok: 0 });
    expect(log.error).toHaveBeenCalled();
  });

  it('uma barbearia falhando não interrompe as outras', async () => {
    findMany.mockResolvedValue([tenant('t1'), tenant('t2'), tenant('t3')]);
    const uazapi = fakeUazapi({
      registrarWebhook: vi.fn(async (token: string) => {
        if (token === 'token-t2') throw new Error('instância fora do ar');
      }),
    });

    const r = await new WebhookResyncService(uazapi).executar(log);

    expect(r).toMatchObject({ total: 3, ok: 2, falhas: 1 });
    expect(r.tenantsComFalha).toEqual(['t2']);
  });

  it('processa toda a fila mesmo com mais tenants que trabalhadores', async () => {
    // A concorrência é 4; com 9 na fila, nenhum pode ficar para trás.
    findMany.mockResolvedValue(Array.from({ length: 9 }, (_, i) => tenant(`t${i}`)));
    const uazapi = fakeUazapi();

    const r = await new WebhookResyncService(uazapi).executar(log);

    expect(r).toMatchObject({ total: 9, ok: 9, falhas: 0 });
    expect(uazapi.registrarWebhook).toHaveBeenCalledTimes(9);
  });

  it('servidor não configurado: não consulta o banco sequer', async () => {
    const uazapi = fakeUazapi({ configurado: false });
    const r = await new WebhookResyncService(uazapi).executar(log);

    expect(findMany).not.toHaveBeenCalled();
    expect(r).toMatchObject({ total: 0 });
  });

  it('sem barbearia com número próprio, não chama o provedor', async () => {
    const uazapi = fakeUazapi();
    const r = await new WebhookResyncService(uazapi).executar(log);

    expect(r).toMatchObject({ total: 0, ok: 0, falhas: 0 });
    expect(uazapi.registrarWebhook).not.toHaveBeenCalled();
  });

  it('usa o segredo do servidor DAS BARBEARIAS quando ele existe', async () => {
    // É nele que as instâncias vivem; apontá-las para o segredo do outro
    // servidor daria 404 em todo evento.
    process.env.__WH_TENANT_SECRET = 'segredo-do-lite-com-tamanho-suficiente';
    findMany.mockResolvedValue([tenant('t1')]);
    const uazapi = fakeUazapi();

    await new WebhookResyncService(uazapi).executar(log);

    expect(uazapi.registrarWebhook).toHaveBeenCalledWith(
      'token-t1',
      'https://api.growingman.com/api/webhooks/uazapi/segredo-do-lite-com-tamanho-suficiente',
    );
  });

  it('cai para o segredo do sistema quando roda tudo num servidor só', async () => {
    findMany.mockResolvedValue([tenant('t1')]);
    const uazapi = fakeUazapi();

    await new WebhookResyncService(uazapi).executar(log);

    expect(uazapi.registrarWebhook).toHaveBeenCalledWith(
      'token-t1',
      'https://api.growingman.com/api/webhooks/uazapi/segredo-novo-com-tamanho-suficiente',
    );
  });
});
