import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ZapiWebhookController } from './zapi-webhook.controller';

const SEGREDO = 'segredo-de-webhook-com-tamanho-ok';

vi.mock('../../config/env', () => ({
  env: { get ZAPI_WEBHOOK_SECRET() { return process.env.__ZAPI_SECRET; } },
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

describe('ZapiWebhookController', () => {
  let controller: ZapiWebhookController;

  beforeEach(() => {
    controller = new ZapiWebhookController();
    process.env.__ZAPI_SECRET = SEGREDO;
  });

  afterEach(() => {
    delete process.env.__ZAPI_SECRET;
  });

  // ───────────────────────────────────────────────────────────────────────────
  // SEC: a Z-API não assina o payload nem envia header de autenticação — a
  // documentação é explícita. O segredo no caminho é a ÚNICA barreira, então é
  // o que mais merece teste.
  // ───────────────────────────────────────────────────────────────────────────
  describe('segredo do caminho', () => {
    it('aceita o webhook com o segredo correto', async () => {
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, { type: 'MessageStatusCallback', status: 'READ' });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
      // A Z-API espera exatamente este corpo.
      expect(state.body).toEqual({ value: true });
    });

    it.each([
      ['errado', 'outro-segredo-qualquer-aqui-ok'],
      ['vazio', ''],
      ['prefixo correto do verdadeiro', SEGREDO.slice(0, 10)],
      ['verdadeiro com sufixo', SEGREDO + 'x'],
    ])('recusa segredo %s', async (_caso, secret) => {
      const { reply, state } = makeReply();
      const { req } = makeReq(secret, { type: 'DisconnectedCallback' });

      await controller.receive(req, reply);

      // 404 e não 401: quem erra o segredo não deve nem descobrir que existe
      // endpoint neste caminho.
      expect(state.statusCode).toBe(404);
    });

    it('recusa tudo quando o segredo NÃO está configurado', async () => {
      // Fail-closed: ausência de configuração não pode virar endpoint aberto.
      delete process.env.__ZAPI_SECRET;
      const { reply, state } = makeReply();
      const { req } = makeReq('qualquer-coisa', { type: 'ConnectedCallback' });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(404);
    });
  });

  describe('tratamento dos eventos', () => {
    it('desconexão vira log de ERRO — derruba login por PIN e lembretes', async () => {
      const { reply } = makeReply();
      const { req, log } = makeReq(SEGREDO, {
        type: 'DisconnectedCallback',
        error: 'Device has been disconnected',
        instanceId: 'inst-1',
      });

      await controller.receive(req, reply);

      expect(log.error).toHaveBeenCalled();
      expect(log.warn).not.toHaveBeenCalled();
    });

    it('reconexão é só informativo', async () => {
      const { reply } = makeReply();
      const { req, log } = makeReq(SEGREDO, { type: 'ConnectedCallback' });

      await controller.receive(req, reply);

      expect(log.info).toHaveBeenCalled();
      expect(log.error).not.toHaveBeenCalled();
    });

    it('status de mensagem NÃO registra o telefone do destinatário', async () => {
      // LGPD: log de aplicação vai para serviço de terceiro e fica retido muito
      // além do necessário. Não é lugar de dado pessoal.
      const { reply } = makeReply();
      const { req, log } = makeReq(SEGREDO, {
        type: 'MessageStatusCallback',
        status: 'READ',
        phone: '5579996352942',
        ids: ['ABC123'],
      });

      await controller.receive(req, reply);

      const registrado = JSON.stringify(log.info.mock.calls);
      expect(registrado).not.toContain('5579996352942');
      expect(registrado).toContain('READ');
    });

    it('envio com FALHA vira aviso — é o que avisa que o PIN não saiu', async () => {
      const { reply } = makeReply();
      const { req, log } = makeReq(SEGREDO, {
        type: 'DeliveryCallback',
        error: 'number does not exist',
        phone: '5579996352942',
      });

      await controller.receive(req, reply);

      expect(log.warn).toHaveBeenCalled();
      // Nem no aviso de falha o telefone entra no log.
      expect(JSON.stringify(log.warn.mock.calls)).not.toContain('5579996352942');
    });

    it('envio BEM-SUCEDIDO não polui o log', async () => {
      // Dispara a cada mensagem enviada; logar todas não informaria nada — nós
      // é que mandamos.
      const { reply, state } = makeReply();
      const { req, log } = makeReq(SEGREDO, {
        type: 'DeliveryCallback',
        phone: '5579996352942',
      });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
      expect(log.warn).not.toHaveBeenCalled();
      expect(log.error).not.toHaveBeenCalled();
    });

    it('tipo desconhecido responde 200 em vez de erro', async () => {
      // Erro aqui faria a Z-API reenviar em laço algo que nunca vamos processar.
      const { reply, state } = makeReply();
      const { req, log } = makeReq(SEGREDO, { type: 'AlgoNovoCallback' });

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
      expect(log.warn).toHaveBeenCalled();
    });

    it('corpo vazio ou sem type não quebra', async () => {
      const { reply, state } = makeReply();
      const { req } = makeReq(SEGREDO, null);

      await controller.receive(req, reply);

      expect(state.statusCode).toBe(200);
    });
  });
});
