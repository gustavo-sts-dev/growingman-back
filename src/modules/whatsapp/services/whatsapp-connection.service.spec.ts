import { describe, it, expect, vi, beforeEach } from 'vitest';

const { findUnique, update, count } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
  count: vi.fn(),
}));

vi.mock('../../../shared/plugins/prisma', () => ({
  prisma: { tenant: { findUnique, update, count } },
}));

vi.mock('../../../config/env', () => ({
  env: {
    get UAZAPI_BASE_URL() { return process.env.__BASE_URL; },
    get UAZAPI_ADMIN_TOKEN() { return process.env.__ADMIN_TOKEN; },
    get UAZAPI_WEBHOOK_SECRET() { return process.env.__WH_SECRET; },
    get PUBLIC_API_URL() { return process.env.__PUBLIC_URL; },
    get UAZAPI_MAX_INSTANCES() { return Number(process.env.__MAX ?? '0'); },
    get ENCRYPTION_KEY() { return 'chave-de-teste-qualquer'; },
  },
}));

import { WhatsappConnectionService } from './whatsapp-connection.service';
import { UazapiError } from '../../../shared/services/uazapi-admin.service';
import { fingerprint, isEncrypted, decrypt } from '../../../shared/utils/crypto';

/** Dublê do cliente admin: nenhum teste toca a rede. */
function fakeUazapi(over: Record<string, unknown> = {}) {
  return {
    configurado: true,
    criarInstancia: vi.fn(async () => ({ id: 'inst-1', token: 'token-novo' })),
    conectar: vi.fn(async () => ({ conectado: false, qrcode: 'data:image/png;base64,AAA' })),
    status: vi.fn(async () => ({ conectado: true, numero: '5511999999999' })),
    desconectar: vi.fn(async () => {}),
    registrarWebhook: vi.fn(async () => {}),
    ...over,
  } as any;
}

const SEM_INSTANCIA = {
  slug: 'barbearia-x',
  wa_instance_id: null,
  wa_instance_token: null,
  wa_number: null,
  wa_addon_enabled: true,
};

describe('WhatsappConnectionService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.__BASE_URL = 'https://uaz.example.com';
    process.env.__ADMIN_TOKEN = 'admin-token';
    process.env.__WH_SECRET = 'segredo-de-webhook-com-tamanho-ok';
    process.env.__PUBLIC_URL = 'https://api.growingman.com';
    delete process.env.__MAX;

    findUnique.mockResolvedValue(SEM_INSTANCIA);
    update.mockResolvedValue({});
    count.mockResolvedValue(0);
  });

  describe('conectar', () => {
    it('cria a instância e GRAVA o token cifrado, nunca em claro', async () => {
      const uazapi = fakeUazapi();
      await new WhatsappConnectionService(uazapi).conectar('t1');

      const dados = update.mock.calls[0][0].data;
      expect(dados.wa_instance_token).not.toBe('token-novo');
      expect(isEncrypted(dados.wa_instance_token)).toBe(true);
      expect(decrypt(dados.wa_instance_token)).toBe('token-novo');
    });

    it('grava o hash do token para o webhook conseguir achar a barbearia', async () => {
      const uazapi = fakeUazapi();
      await new WhatsappConnectionService(uazapi).conectar('t1');

      expect(update.mock.calls[0][0].data.wa_instance_token_hash).toBe(
        fingerprint('token-novo'),
      );
    });

    it('registra o webhook ANTES de pedir o QR', async () => {
      // Se o pareamento acontecesse antes do webhook existir, o evento de
      // conexão se perderia e o painel ficaria "aguardando" para sempre.
      const ordem: string[] = [];
      const uazapi = fakeUazapi({
        registrarWebhook: vi.fn(async () => { ordem.push('webhook'); }),
        conectar: vi.fn(async () => { ordem.push('connect'); return { conectado: false }; }),
      });

      await new WhatsappConnectionService(uazapi).conectar('t1');

      expect(ordem).toEqual(['webhook', 'connect']);
      expect(uazapi.registrarWebhook).toHaveBeenCalledWith(
        'token-novo',
        'https://api.growingman.com/api/webhooks/uazapi/segredo-de-webhook-com-tamanho-ok',
      );
    });

    it('webhook falhando não impede a conexão', async () => {
      // Sem webhook o pareamento ainda funciona — o painel descobre pelo status.
      // Abortar aqui deixaria a barbearia sem conseguir conectar de jeito nenhum.
      const uazapi = fakeUazapi({
        registrarWebhook: vi.fn(async () => { throw new Error('timeout'); }),
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(new WhatsappConnectionService(uazapi).conectar('t1')).resolves.toMatchObject({
        provisionado: true,
      });
      expect(uazapi.conectar).toHaveBeenCalled();
    });

    it('NÃO cria segunda instância quando a barbearia já tem uma', async () => {
      // Criar duplicata queima vaga do plano e deixa sessão órfã no servidor.
      const jaTem = {
        ...SEM_INSTANCIA,
        wa_instance_id: 'inst-1',
        wa_instance_token: (await import('../../../shared/utils/crypto')).encrypt('token-antigo'),
      };
      findUnique.mockResolvedValue(jaTem);
      const uazapi = fakeUazapi();

      await new WhatsappConnectionService(uazapi).conectar('t1');

      expect(uazapi.criarInstancia).not.toHaveBeenCalled();
      expect(uazapi.conectar).toHaveBeenCalledWith('token-antigo', undefined);
    });

    it('barra quando o plano já está no teto de instâncias', async () => {
      process.env.__MAX = '2';
      count.mockResolvedValue(2);
      const uazapi = fakeUazapi();

      await expect(
        new WhatsappConnectionService(uazapi).conectar('t1'),
      ).rejects.toMatchObject({ statusCode: 409 });

      // O ponto: não gastou vaga tentando e falhando lá no provedor.
      expect(uazapi.criarInstancia).not.toHaveBeenCalled();
    });

    it('sem teto configurado não consulta nem barra', async () => {
      const uazapi = fakeUazapi();
      await new WhatsappConnectionService(uazapi).conectar('t1');
      expect(count).not.toHaveBeenCalled();
    });

    it('erro do provedor vira 502 com mensagem legível, sem vazar o cru', async () => {
      const uazapi = fakeUazapi({
        criarInstancia: vi.fn(async () => {
          throw new UazapiError('uazapi /instance/init: Unauthorized', 401, { error: 'Unauthorized' });
        }),
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const erro = await new WhatsappConnectionService(uazapi).conectar('t1').catch((e) => e);

      expect(erro.statusCode).toBe(502);
      expect(erro.message).not.toContain('Unauthorized');
    });

    it('sem admintoken configurado, responde 503 em vez de tentar', async () => {
      const uazapi = fakeUazapi({ configurado: false });
      await expect(
        new WhatsappConnectionService(uazapi).conectar('t1'),
      ).rejects.toMatchObject({ statusCode: 503 });
    });
  });

  describe('status', () => {
    it('provedor fora do ar não derruba a tela de configurações', async () => {
      findUnique.mockResolvedValue({
        ...SEM_INSTANCIA,
        wa_instance_token: (await import('../../../shared/utils/crypto')).encrypt('tok'),
        wa_number: '5511988887777',
      });
      const uazapi = fakeUazapi({
        status: vi.fn(async () => { throw new Error('ECONNREFUSED'); }),
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(new WhatsappConnectionService(uazapi).status('t1')).resolves.toEqual({
        provisionado: true,
        conectado: false,
        numero: '5511988887777',
        disponivel: true,
        // Sem cota contratada: o cartão nem menciona atendimento automático.
        ia: null,
      });
    });

    it('sem admintoken no servidor, marca indisponível para o painel esconder', async () => {
      const uazapi = fakeUazapi({ configurado: false });
      await expect(new WhatsappConnectionService(uazapi).status('t1')).resolves.toMatchObject({
        disponivel: false,
      });
    });
  });

  describe('desconectar', () => {
    it('limpa o banco mesmo com o provedor fora do ar', async () => {
      // O contrário prenderia a barbearia a uma instância que ela não quer mais.
      findUnique.mockResolvedValue({
        ...SEM_INSTANCIA,
        wa_instance_token: (await import('../../../shared/utils/crypto')).encrypt('tok'),
      });
      const uazapi = fakeUazapi({
        desconectar: vi.fn(async () => { throw new Error('502'); }),
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await new WhatsappConnectionService(uazapi).desconectar('t1');

      expect(update.mock.calls[0][0].data).toMatchObject({
        wa_instance_token: null,
        wa_instance_token_hash: null,
        whatsapp_session_status: 'DISCONNECTED',
      });
    });

    it('barbearia sem instância é no-op', async () => {
      const uazapi = fakeUazapi();
      await new WhatsappConnectionService(uazapi).desconectar('t1');
      expect(update).not.toHaveBeenCalled();
      expect(uazapi.desconectar).not.toHaveBeenCalled();
    });
  });

  describe('trava de cobrança do add-on', () => {
    it('barbearia sem o add-on não consegue conectar — 403, não 503', async () => {
      // Sem isto qualquer barbearia clicaria em conectar e ocuparia uma vaga do
      // plano do servidor sem ter pago. 403 porque não é o servidor que está
      // fora: é esta barbearia que não contratou.
      findUnique.mockResolvedValue({ ...SEM_INSTANCIA, wa_addon_enabled: false });
      const uazapi = fakeUazapi();

      const erro = await new WhatsappConnectionService(uazapi).conectar('t1').catch((e) => e);

      expect(erro.statusCode).toBe(403);
      expect(uazapi.criarInstancia).not.toHaveBeenCalled();
    });

    it('sem o add-on e sem instância, o cartão nem aparece', async () => {
      findUnique.mockResolvedValue({ ...SEM_INSTANCIA, wa_addon_enabled: false });

      await expect(
        new WhatsappConnectionService(fakeUazapi()).status('t1'),
      ).resolves.toMatchObject({ disponivel: false });
    });

    it('quem JÁ tem instância continua vendo o cartão mesmo com o add-on desligado', async () => {
      // É como ela consegue desconectar. Esconder deixaria a barbearia presa a
      // uma instância que ela não vê e não usa.
      findUnique.mockResolvedValue({
        ...SEM_INSTANCIA,
        wa_addon_enabled: false,
        wa_instance_token: (await import('../../../shared/utils/crypto')).encrypt('tok'),
        wa_number: '5511988887777',
      });

      await expect(
        new WhatsappConnectionService(fakeUazapi()).status('t1'),
      ).resolves.toMatchObject({ disponivel: true, provisionado: true });
    });
  });
});
