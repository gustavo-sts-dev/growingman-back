import type { IncomingMessage, ServerResponse } from 'node:http';
import { app } from '../src/app';
import { setVapid } from '../src/modules/push/push.service';
import { prismaBase } from '../src/shared/plugins/prisma';

let readyPromise: Promise<void> | null = null;
let vapidInitialized = false;
let shutdownRegistered = false;

function registerGracefulShutdown(): void {
  if (shutdownRegistered) return;
  shutdownRegistered = true;

  // Fluid Compute envia SIGTERM antes de encerrar a instância (~500 ms).
  process.once('SIGTERM', () => {
    void Promise.allSettled([app.close(), prismaBase.$disconnect()]);
  });
}

async function ensureAppReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = (async () => {
      if (!vapidInitialized) {
        setVapid(app.log);
        vapidInitialized = true;
      }
      registerGracefulShutdown();
      await app.ready();
    })().catch((error) => {
      // Não deixa uma falha transitória no boot envenenar invocações futuras.
      readyPromise = null;
      throw error;
    });
  }

  await readyPromise;
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    await ensureAppReady();

    await new Promise<void>((resolve) => {
      const done = () => {
        res.off('finish', done);
        res.off('close', done);
        resolve();
      };
      res.once('finish', done);
      res.once('close', done);
      app.server.emit('request', req, res);
    });
  } catch (error) {
    app.log.error({ err: error }, 'Unhandled error in Vercel API handler');

    if (res.writableEnded) return;

    const isDev = process.env.NODE_ENV === 'development';
    const message =
      isDev && error instanceof Error ? error.message : 'Internal server error';

    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        error: 'Internal Server Error',
        message,
      }),
    );
  }
}
