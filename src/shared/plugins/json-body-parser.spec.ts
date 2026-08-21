import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fastify, { type FastifyInstance } from 'fastify';
import { jsonBodyParser } from './json-body-parser';

/**
 * Instância Fastify real (não um dublê): o que importa aqui é o comportamento
 * do parser dentro do ciclo de vida do framework, não a função isolada.
 */
function makeApp() {
  const app = fastify();
  app.addContentTypeParser('application/json', { parseAs: 'string' }, jsonBodyParser);

  // Espelha a rota que quebrava: DELETE que não lê o corpo.
  app.delete('/payments/mp/oauth', async () => ({ disconnected: true }));
  // Rota que ecoa o corpo, para conferir o que o parser entregou.
  app.post('/echo', async (req) => ({ recebido: req.body }));
  // Rota com corpo obrigatório, para provar que a validação continua de pé.
  app.post(
    '/exige-corpo',
    { schema: { body: { type: 'object', required: ['nome'], properties: { nome: { type: 'string' } } } } },
    async () => ({ ok: true }),
  );

  return app;
}

describe('jsonBodyParser', () => {
  let app: FastifyInstance;

  beforeEach(() => {
    app = makeApp();
  });

  afterEach(async () => {
    await app.close();
  });

  // REGRESSÃO: em produção, desconectar o Mercado Pago falhava porque o cliente
  // anunciava `Content-Type: application/json` sem mandar corpo. O parser padrão
  // do Fastify recusa isso (FST_ERR_CTP_EMPTY_JSON_BODY) mesmo numa rota que
  // sequer lê o corpo.
  it('DELETE anunciando JSON sem corpo agora funciona', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/payments/mp/oauth',
      headers: { 'content-type': 'application/json' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ disconnected: true });
  });

  it.each([
    ['vazio', ''],
    ['só espaços', '   '],
  ])('corpo %s vira objeto vazio', async (_caso, payload) => {
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { 'content-type': 'application/json' },
      payload,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ recebido: {} });
  });

  it('JSON válido continua sendo entregue normalmente', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ nome: 'Gustavo', itens: [1, 2] }),
    });

    expect(res.json()).toEqual({ recebido: { nome: 'Gustavo', itens: [1, 2] } });
  });

  it('JSON malformado continua sendo 400 — tolerar vazio não é tolerar lixo', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { 'content-type': 'application/json' },
      payload: '{"nome": ',
    });

    expect(res.statusCode).toBe(400);
  });

  it('rota que EXIGE corpo continua recusando o vazio — e com mensagem útil', async () => {
    // A tolerância do parser não pode virar buraco de validação: o corpo vazio
    // chega como {} e o schema reprova por campo obrigatório ausente, que é uma
    // mensagem que serve para quem está integrando.
    const res = await app.inject({
      method: 'POST',
      url: '/exige-corpo',
      headers: { 'content-type': 'application/json' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/nome/);
  });
});
