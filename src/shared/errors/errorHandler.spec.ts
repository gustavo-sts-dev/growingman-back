import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError, z } from 'zod';
import { Prisma } from '@prisma/client';
import { errorHandler } from './errorHandler';
import { AppError } from './AppError';

/** Reply mínimo que registra o status e o corpo enviados. */
function makeReply() {
  const state = { statusCode: 0, body: undefined as unknown };
  const reply = {
    status(code: number) {
      state.statusCode = code;
      return this;
    },
    send(payload: unknown) {
      state.body = payload;
      return this;
    },
  };
  return { reply: reply as unknown as FastifyReply, state };
}

function makeRequest() {
  return {
    url: '/api/payments/mp/oauth',
    log: { error: vi.fn(), warn: vi.fn() },
  } as unknown as FastifyRequest;
}

describe('errorHandler', () => {
  let request: FastifyRequest;

  beforeEach(() => {
    request = makeRequest();
    delete process.env.NODE_ENV;
  });

  it('preserva status e código de um AppError', () => {
    const { reply, state } = makeReply();
    errorHandler(new AppError('Slug em uso', 409, 'CONFLICT') as FastifyError, request, reply);

    expect(state.statusCode).toBe(409);
    expect(state.body).toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });

  it('traduz ZodError em 400 de validação', () => {
    const { reply, state } = makeReply();
    const zodError = z.object({ nome: z.string() }).safeParse({}).error as ZodError;

    errorHandler(zodError as unknown as FastifyError, request, reply);

    expect(state.statusCode).toBe(400);
    expect(state.body).toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('traduz P2025 do Prisma em 404', () => {
    const { reply, state } = makeReply();
    const notFound = new Prisma.PrismaClientKnownRequestError('não achou', {
      code: 'P2025',
      clientVersion: '7.8.0',
    });

    errorHandler(notFound as unknown as FastifyError, request, reply);

    expect(state.statusCode).toBe(404);
    expect(state.body).toMatchObject({ code: 'NOT_FOUND' });
  });

  describe('erros de cliente vindos do Fastify', () => {
    // REGRESSÃO: em produção o DELETE /payments/mp/oauth respondia 500 porque o
    // erro do parser (corpo vazio com content-type JSON) já vinha com
    // statusCode 400 e mesmo assim caía no fallback. Além de confundir o
    // cliente, isso deixava qualquer um gerar "erro do servidor" à vontade e
    // afogava o monitoramento em 500 falsos.
    it('respeita o statusCode 4xx em vez de responder 500', () => {
      const { reply, state } = makeReply();
      const parserError = Object.assign(new Error('Body cannot be empty when content-type is set to \'application/json\''), {
        code: 'FST_ERR_CTP_EMPTY_JSON_BODY',
        statusCode: 400,
        name: 'FastifyError',
      }) as FastifyError;

      errorHandler(parserError, request, reply);

      expect(state.statusCode).toBe(400);
      expect(state.body).toMatchObject({
        statusCode: 400,
        code: 'FST_ERR_CTP_EMPTY_JSON_BODY',
      });
    });

    it.each([
      ['payload grande demais', 'FST_ERR_CTP_BODY_TOO_LARGE', 413],
      ['limite de requisições', 'FST_ERR_RATE_LIMIT', 429],
      ['JSON malformado', 'FST_ERR_CTP_INVALID_JSON_BODY', 400],
    ])('mantém %s como %s', (_nome, code, statusCode) => {
      const { reply, state } = makeReply();
      const error = Object.assign(new Error('erro de cliente'), { code, statusCode }) as FastifyError;

      errorHandler(error, request, reply);

      expect(state.statusCode).toBe(statusCode);
    });

    it('registra como aviso, não como erro — não é falha do servidor', () => {
      const { reply } = makeReply();
      const error = Object.assign(new Error('vazio'), {
        code: 'FST_ERR_CTP_EMPTY_JSON_BODY',
        statusCode: 400,
      }) as FastifyError;

      errorHandler(error, request, reply);

      expect(request.log.warn).toHaveBeenCalled();
      expect(request.log.error).not.toHaveBeenCalled();
    });

    it('NÃO captura 5xx do framework: esses são falha real e viram 500', () => {
      const { reply, state } = makeReply();
      const error = Object.assign(new Error('gateway'), { statusCode: 502 }) as FastifyError;

      errorHandler(error, request, reply);

      expect(state.statusCode).toBe(500);
      expect(request.log.error).toHaveBeenCalled();
    });
  });

  describe('vazamento de informação', () => {
    it('em produção não devolve mensagem interna nem stack', () => {
      process.env.NODE_ENV = 'production';
      const { reply, state } = makeReply();
      const boom = new Error('conexão com o banco falhou em 10.0.0.5:5432');

      errorHandler(boom as FastifyError, request, reply);

      expect(state.statusCode).toBe(500);
      expect(state.body).toEqual({
        statusCode: 500,
        code: 'INTERNAL_ERROR',
        message: 'Erro interno do servidor',
      });
      expect(JSON.stringify(state.body)).not.toContain('10.0.0.5');
    });

    it('fora de produção devolve mensagem e stack para depuração', () => {
      process.env.NODE_ENV = 'development';
      const { reply, state } = makeReply();

      errorHandler(new Error('detalhe útil') as FastifyError, request, reply);

      expect(state.body).toMatchObject({ message: 'detalhe útil' });
      expect(state.body).toHaveProperty('stack');
    });
  });
});
