import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { UazapiWebhookController } from './uazapi-webhook.controller';

const SEGREDO = 'segredo-de-webhook-com-tamanho-ok';
const TOKEN = '73adfccc-2b41-46fc-a361-6a1d8b762f68';

/**
 * `vi.hoisted` porque a fábrica do `vi.mock` é içada para o topo do arquivo — um
 * `const` normal ainda não existiria quando ela roda.
 */
const { findUnique, update } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
}));

const { responder, enviar } = vi.hoisted(() => ({
  responder: vi.fn(async () => ({ texto: 'resposta do agente', usouModelo: true })),
  enviar: vi.fn(async () => true),
}));

vi.mock('../ai/services/agent.service', () => ({ agentService: { responder } }));
vi.mock('../../shared/services/whatsapp.service', () => ({
  whatsappService: { sendFromTenant: enviar },
}));

vi.mock('../../shared/plugins/prisma', () => ({
  prismaBase: { tenant: { findUnique, update } },
}));

vi.mock('../../config/env', () => ({
  env: {
    get UAZAPI_WEBHOOK_SECRET() { return process.env.__UAZAPI_SECRET; },
    get UAZAPI_TENANT_WEBHOOK_SECRET() { return process.env.__UAZAPI_TENANT_SECRET; },
    get UAZAPI_TOKEN() { return process.env.__UAZAPI_TOKEN; },
  },
}));

function makeReply() {
  const state = { statusCode: 0, body: undefined as unknown };
  const reply = {
    code(c: number) { state.statusCode = c; return this; },
    send(p: unknown) { state.body = p; return this; },
  };
  return { reply: reply as unknown as FastifyReply, state };
}

function makeReq(secret: string, body: unknown) {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return {
    req: { params: { secret }, body, log } as unknown as FastifyRequest<{ Params: { secret: string } }>,
    log,
  };
}

describe('UazapiWebhookController', () => {
  let controller: UazapiWebhookController;

  beforeEach(() => {
    controller = new UazapiWebhookController();
    process.env.__UAZAPI_SECRET = SEGREDO;
    process.env.__UAZAPI_TOKEN = TOKEN;
    // Limpa o HISTÓRICO (mockClear, não mockReset): sem isto as chamadas de um
    // teste vazam para o seguinte e um `not.toHaveBeenCalled()` falha sozinho.
    findUnique.mockClear();
    update.mockClear();
    // Padrão: token desconhecido. Cada teste que quer uma barbearia diz isso.
    findUnique.mockResolvedValue(null);
    update.mockResolvedValue({});
    responder.mockClear();
    enviar.mockClear();
    responder.mockResolvedValue({ texto: 'resposta do agente', usouModelo: true });
  });

  afterEach(() => {
    delete process.env.__UAZAPI_TENANT_SECRET;
    delete process.env.__UAZAPI_SECRET;
    delete process.env.__UAZAPI_TOKEN;
  });

  // ───────────────────────────────────────────────────────────────────────────
  // SEC: a uazapi não assina o payload. O segredo no caminho é a barreira que
  // não depende do provedor, então é o que mais merece teste.
  // ───────────────────────────────────────────────────────────────────────────
  describe('segredo do caminho', () => {
    it('aceita o webhook com o segredo correto', async () => {
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, { EventType: 'connection', token: TOKEN, connected: true });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
      expect(state.body).toEqual({ value: true });
    });

    it.each([
      ['errado', 'outro-segredo-qualquer-aqui-ok'],
      ['vazio', ''],
      ['prefixo correto do verdadeiro', SEGREDO.slice(0, 10)],
      ['verdadeiro com sufixo', SEGREDO + 'x'],
    ])('recusa segredo %s', async (_caso, secret) => {
      const { reply, state } = makeReply();
      const { req } = makeReq(secret, { EventType: 'connection' });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(404);
    });

    it('recusa tudo quando o segredo NÃO está configurado', async () => {
      // Fail-closed: ausência de configuração não pode virar endpoint aberto.
      delete process.env.__UAZAPI_SECRET;
      const { reply, state } = makeReply();
      const { req } = makeReq('qualquer-coisa', { EventType: 'connection' });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(404);
    });
  });

  describe('token da instância no corpo (2ª camada)', () => {
    it('recusa quando o token do corpo não é do sistema nem de barbearia alguma', async () => {
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, { EventType: 'connection', token: 'token-de-outra-instancia' });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(404);
      expect(update).not.toHaveBeenCalled();
    });

    it('aceita quando o corpo não traz token — a uazapi não o promete em todo evento', async () => {
      // Reprovar por ausência derrubaria um `connection` legítimo, que é
      // justamente o evento pelo qual este endpoint existe.
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, { EventType: 'connection', connected: false });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
    });
  });

  describe('tratamento dos eventos', () => {
    it.each([
      ['campo `connected` na raiz', { connected: false }],
      ['`status` textual dentro de instance', { instance: { status: 'disconnected' } }],
      ['`loggedIn` dentro de status', { status: { loggedIn: false } }],
    ])('desconexão detectada por %s vira log de ERRO', async (_caso, corpo) => {
      // ERRO de propósito: a uazapi só entra em jogo quando a Z-API já caiu.
      // Perder a reserva derruba de vez o login por PIN e os lembretes.
      const { reply } = makeReply();
      const { req, log } = makeReq(SEGREDO, { EventType: 'connection', token: TOKEN, ...corpo });

      await controller.receive(req, reply);

      expect(log.error).toHaveBeenCalled();
      expect(log.warn).not.toHaveBeenCalled();
    });

    it('reconexão é só informativa', async () => {
      const { reply } = makeReply();
      const { req, log } = makeReq(SEGREDO, {
        EventType: 'connection',
        token: TOKEN,
        instance: { status: 'connected' },
      });

      await controller.receive(req, reply);

      expect(log.info).toHaveBeenCalled();
      expect(log.error).not.toHaveBeenCalled();
    });

    it('conexão em formato não reconhecido vira aviso com o corpo, para ajuste', async () => {
      // A uazapi não documenta o formato interno; o corpo cru é como se
      // descobre onde ela põe o estado. Evento de conexão não tem dado de
      // cliente — é da nossa própria instância.
      const { reply, state } = makeReply();
      const { req, log } = makeReq(SEGREDO, { EventType: 'connection', token: TOKEN, algo: 'novo' });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
      expect(log.warn).toHaveBeenCalled();
      expect(JSON.stringify(log.warn.mock.calls)).toContain('novo');
    });

    it('status de mensagem NÃO registra telefone nem texto', async () => {
      // LGPD: log de aplicação vai para serviço de terceiro e fica retido muito
      // além do necessário. Não é lugar de dado pessoal.
      const { reply } = makeReply();
      const { req, log } = makeReq(SEGREDO, {
        EventType: 'messages_update',
        token: TOKEN,
        message: { status: 'DELIVERY_ACK', sender: '5579996352942', text: 'seu PIN é 1234' },
      });

      await controller.receive(req, reply);

      const registrado = JSON.stringify(log.info.mock.calls);
      expect(registrado).not.toContain('5579996352942');
      expect(registrado).not.toContain('1234');
      expect(registrado).toContain('DELIVERY_ACK');
    });

    it('tipo desconhecido responde 200 em vez de erro', async () => {
      // A uazapi reenvia 3 vezes quando a resposta não é 2xx; não faz sentido
      // reprocessar algo que nunca vamos usar.
      const { reply, state } = makeReply();
      const { req, log } = makeReq(SEGREDO, { EventType: 'presence', token: TOKEN });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
      expect(log.warn).toHaveBeenCalled();
    });

    it('corpo vazio ou sem EventType não quebra', async () => {
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, null);

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
    });
  });

  describe('instância de barbearia (número próprio)', () => {
    const TOKEN_DA_BARBEARIA = 'token-da-instancia-da-barbearia';

    it('aceita o evento e marca a barbearia como conectada', async () => {
      // O token não é o do sistema: antes desta trilha isso era 404, o que
      // barraria todo evento das barbearias que plugaram número próprio.
      findUnique.mockResolvedValue({ id: 'tenant-1' });
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, {
        EventType: 'connection',
        token: TOKEN_DA_BARBEARIA,
        connected: true,
      });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'tenant-1' },
          data: expect.objectContaining({ whatsapp_session_status: 'CONNECTED' }),
        }),
      );
    });

    it('marca como desconectada sem tratar como queda do fallback do sistema', async () => {
      // A instância da barbearia caindo não é catástrofe: o envio dela volta
      // sozinho para o número do sistema. O log de ERRO é reservado para a
      // queda da uazapi do sistema, que derruba PIN e lembretes de todo mundo.
      findUnique.mockResolvedValue({ id: 'tenant-1' });
      const { reply, state } = makeReply();
      const { req, log } = makeReq(SEGREDO, {
        EventType: 'connection',
        token: TOKEN_DA_BARBEARIA,
        connected: false,
      });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ whatsapp_session_status: 'DISCONNECTED' }),
        }),
      );
      expect(log.error).not.toHaveBeenCalled();
    });

    it('busca a barbearia pelo HASH do token, nunca pelo token cru', async () => {
      // O token fica cifrado com IV aleatório: procurar pelo valor cru não
      // acharia nada, e guardá-lo em claro para poder procurar seria o bug.
      findUnique.mockResolvedValue({ id: 'tenant-1' });
      const { reply } = makeReply();
      const { req } = makeReq(SEGREDO, {
        EventType: 'connection',
        token: TOKEN_DA_BARBEARIA,
        connected: true,
      });

      await controller.receive(req, reply);

      const where = findUnique.mock.calls[0][0].where;
      expect(where.wa_instance_token_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(where.wa_instance_token_hash).not.toBe(TOKEN_DA_BARBEARIA);
    });

    it('token do SISTEMA não vai parar em barbearia nenhuma', async () => {
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, {
        EventType: 'connection',
        token: TOKEN,
        connected: true,
      });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
      expect(findUnique).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('mensagem recebida (agente de atendimento)', () => {
    const TOKEN_BARBEARIA = 'token-da-barbearia';

    const evento = (message: Record<string, unknown>) => ({
      EventType: 'messages',
      token: TOKEN_BARBEARIA,
      message,
    });

    /** O handler dispara sem await; deixa a microtask rodar. */
    const drenar = () => new Promise((r) => setTimeout(r, 0));

    beforeEach(() => findUnique.mockResolvedValue({ id: 'tenant-1' }));

    it('responde e devolve pelo número da barbearia', async () => {
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, evento({ chatid: '5511999999999', text: 'quero cortar' }));

      await controller.receive(req, reply);
      await drenar();

      expect(state.statusCode).toBe(200);
      expect(responder).toHaveBeenCalledWith('tenant-1', '5511999999999', 'quero cortar');
      expect(enviar).toHaveBeenCalledWith('tenant-1', '5511999999999', 'resposta do agente', 'UTILITY');
    });

    it('IGNORA o eco da própria resposta', async () => {
      // Sem isto o agente responderia a si mesmo, em laço, até a cota acabar.
      const { reply } = makeReply();
      const { req } = makeReq(
        SEGREDO,
        evento({ chatid: '5511999999999', text: 'resposta do agente', fromMe: true }),
      );

      await controller.receive(req, reply);
      await drenar();

      expect(responder).not.toHaveBeenCalled();
    });

    it('ignora grupo', async () => {
      // Responder num grupo expõe a conversa a todo mundo, e o agente não sabe
      // com quem está falando.
      const { reply } = makeReply();
      const { req } = makeReq(SEGREDO, evento({ chatid: '12345@g.us', text: 'oi' }));

      await controller.receive(req, reply);
      await drenar();

      expect(responder).not.toHaveBeenCalled();
    });

    it('ignora mensagem sem texto (áudio, figurinha)', async () => {
      const { reply } = makeReply();
      const { req } = makeReq(SEGREDO, evento({ chatid: '5511999999999', audio: 'base64...' }));

      await controller.receive(req, reply);
      await drenar();

      expect(responder).not.toHaveBeenCalled();
    });

    it('mensagem no número do SISTEMA não aciona o agente', async () => {
      // O número da plataforma manda PIN e aviso; um agente ali falaria em nome
      // de uma barbearia que não dá para identificar.
      const { reply } = makeReply();
      const { req } = makeReq(SEGREDO, {
        EventType: 'messages',
        token: TOKEN,
        message: { chatid: '5511999999999', text: 'oi' },
      });

      await controller.receive(req, reply);
      await drenar();

      expect(responder).not.toHaveBeenCalled();
    });

    it('responde 200 na hora, sem esperar o agente', async () => {
      // A uazapi reenvia quando a resposta não é 2xx; segurar aqui faria o
      // cliente receber a mesma resposta duas vezes.
      let liberar: () => void = () => {};
      responder.mockReturnValue(new Promise((r) => { liberar = () => r({ texto: 'x', usouModelo: true }); }) as any);

      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, evento({ chatid: '5511999999999', text: 'oi' }));

      await controller.receive(req, reply);
      expect(state.statusCode).toBe(200);
      expect(enviar).not.toHaveBeenCalled();

      liberar();
      await drenar();
    });

    it('falha do agente não derruba o processo', async () => {
      responder.mockRejectedValueOnce(new Error('modelo fora do ar'));
      const { reply, state } = makeReply();
      const { req, log } = makeReq(SEGREDO, evento({ chatid: '5511999999999', text: 'oi' }));

      await controller.receive(req, reply);
      await drenar();

      expect(state.statusCode).toBe(200);
      expect(log.error).toHaveBeenCalled();
    });
  });

  describe('dois servidores, dois segredos', () => {
    const SEGREDO_TENANTS = 'segredo-do-servidor-das-barbearias';

    it('aceita o segredo do servidor DAS BARBEARIAS', async () => {
      // Cada servidor uazapi tem o seu, e os dois postam nesta mesma rota.
      process.env.__UAZAPI_TENANT_SECRET = SEGREDO_TENANTS;
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO_TENANTS, { EventType: 'connection', connected: true });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
    });

    it('continua aceitando o segredo do servidor do SISTEMA', async () => {
      process.env.__UAZAPI_TENANT_SECRET = SEGREDO_TENANTS;
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, { EventType: 'connection', connected: true });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
    });

    it('recusa um segredo que não é nenhum dos dois', async () => {
      process.env.__UAZAPI_TENANT_SECRET = SEGREDO_TENANTS;
      const { reply, state } = makeReply();
      const { req } = makeReq('segredo-que-ninguem-configurou-aqui', { EventType: 'connection' });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(404);
    });

    it('sem NENHUM segredo configurado, a rota não existe', async () => {
      delete process.env.__UAZAPI_SECRET;
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, { EventType: 'connection' });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(404);
    });
  });
});
