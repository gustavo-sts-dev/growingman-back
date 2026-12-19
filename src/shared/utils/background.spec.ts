import { describe, it, expect, vi, beforeEach } from 'vitest';

const waitUntilMock = vi.fn();

vi.mock('@vercel/functions', () => ({
  waitUntil: (promise: Promise<unknown>) => waitUntilMock(promise),
}));

import { runInBackground } from './background';

describe('runInBackground', () => {
  beforeEach(() => {
    waitUntilMock.mockReset();
  });

  it('registra a promise no waitUntil da Vercel', async () => {
    runInBackground(Promise.resolve('ok'));

    expect(waitUntilMock).toHaveBeenCalledTimes(1);
    const registered = waitUntilMock.mock.calls[0][0] as Promise<unknown>;
    await expect(registered).resolves.toBe('ok');
  });

  it('encaminha falhas para onError sem gerar unhandledRejection', async () => {
    const onError = vi.fn();
    const erro = new Error('falha transitória');

    runInBackground(Promise.reject(erro), onError);

    const registered = waitUntilMock.mock.calls[0][0] as Promise<unknown>;
    await expect(registered).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith(erro);
  });

  it('registra erro no console quando onError não é informado', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const erro = new Error('falha sem callback');

    runInBackground(Promise.reject(erro));

    const registered = waitUntilMock.mock.calls[0][0] as Promise<unknown>;
    await expect(registered).resolves.toBeUndefined();
    expect(consoleSpy).toHaveBeenCalledWith(
      '[background] Unhandled background task error:',
      erro,
    );
    consoleSpy.mockRestore();
  });
});
