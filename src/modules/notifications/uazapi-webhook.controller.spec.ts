import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { UazapiWebhookController } from './uazapi-webhook.controller';

const SEGREDO = 'segredo-de-webhook-com-tamanho-ok';
const TOKEN = '73adfccc-2b41-46fc-a361-6a1d8b762f68';

vi.mock('../../config/env', () => ({
  env: {
    get UAZAPI_WEBHOOK_SECRET() { return process.env.__UAZAPI_SECRET; },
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
  });

  afterEach(() => {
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
    it('recusa quando o token do corpo diverge do configurado', async () => {
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, { EventType: 'connection', token: 'token-de-outra-instancia' });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(404);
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
});
