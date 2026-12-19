import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const readyMock = vi.fn<() => Promise<void>>();
const closeMock = vi.fn<() => Promise<void>>();
const emitMock = vi.fn();
const logErrorMock = vi.fn();
const setVapidMock = vi.fn();
const disconnectMock = vi.fn<() => Promise<void>>();

vi.mock('../../app', () => ({
  app: {
    ready: () => readyMock(),
    close: () => closeMock(),
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: (...args: unknown[]) => logErrorMock(...args),
    },
    server: {
      emit: (...args: unknown[]) => emitMock(...args),
    },
  },
}));

vi.mock('../../modules/push/push.service', () => ({
  setVapid: (log: unknown) => setVapidMock(log),
}));

vi.mock('../plugins/prisma', () => ({
  prismaBase: {
    $disconnect: () => disconnectMock(),
  },
}));

function criarResponseFake() {
  const emitter = new EventEmitter();
  const headers: Record<string, string> = {};
  let body = '';
  const res = Object.assign(emitter, {
    statusCode: 200,
    writableEnded: false,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    end(chunk?: string) {
      if (chunk) body += chunk;
      res.writableEnded = true;
      emitter.emit('finish');
    },
  });

  return {
    res: res as unknown as ServerResponse,
    headers,
    getBody: () => body,
  };
}

describe('Vercel API handler (api/index.ts)', () => {
  beforeEach(() => {
    vi.resetModules();
    readyMock.mockReset().mockResolvedValue(undefined);
    closeMock.mockReset().mockResolvedValue(undefined);
    emitMock.mockReset();
    logErrorMock.mockReset();
    setVapidMock.mockReset();
    disconnectMock.mockReset().mockResolvedValue(undefined);
  });

  it('inicializa VAPID e app.ready() apenas uma vez em múltiplas requisições', async () => {
    emitMock.mockImplementation((_event: string, _req: unknown, res: ServerResponse) => {
      res.end('ok');
    });

    const { default: handler } = await import('../../../api/index');
    const req = {} as IncomingMessage;

    const r1 = criarResponseFake();
    const r2 = criarResponseFake();

    await handler(req, r1.res);
    await handler(req, r2.res);

    expect(setVapidMock).toHaveBeenCalledTimes(1);
    expect(readyMock).toHaveBeenCalledTimes(1);
    expect(emitMock).toHaveBeenCalledTimes(2);
    expect(r1.getBody()).toBe('ok');
    expect(r2.getBody()).toBe('ok');
  });

  it('não envenena requisições futuras se app.ready() falhar no cold start', async () => {
    const previousEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      readyMock
        .mockRejectedValueOnce(new Error('DB temporariamente indisponível'))
        .mockResolvedValueOnce(undefined);
      emitMock.mockImplementation((_event: string, _req: unknown, res: ServerResponse) => {
        res.end('recovered');
      });

      const { default: handler } = await import('../../../api/index');
      const req = {} as IncomingMessage;

      const r1 = criarResponseFake();
      await handler(req, r1.res);

      expect(r1.res.statusCode).toBe(500);
      expect(r1.headers['content-type']).toBe('application/json');
      const payload = JSON.parse(r1.getBody()) as Record<string, unknown>;
      // SEC: em produção nunca vaza mensagem interna nem stack trace.
      expect(payload).toEqual({
        error: 'Internal Server Error',
        message: 'Internal server error',
      });
      expect(payload.stack).toBeUndefined();

      const r2 = criarResponseFake();
      await handler(req, r2.res);

      expect(readyMock).toHaveBeenCalledTimes(2);
      expect(r2.getBody()).toBe('recovered');
    } finally {
      process.env.NODE_ENV = previousEnv;
    }
  });
});
