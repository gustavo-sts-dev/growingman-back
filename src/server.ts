import 'dotenv/config';
import { app } from './app';
import { env } from './config/env';
import { prismaBase } from './shared/plugins/prisma';

let shuttingDown = false;

async function gracefulShutdown(reason: string, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  app.log.info({ reason }, 'Shutting down gracefully');

  const forceExit = setTimeout(() => {
    app.log.error('Graceful shutdown timed out');
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  try {
    await app.close();
    await prismaBase.$disconnect();
    clearTimeout(forceExit);
    process.exit(exitCode);
  } catch (error) {
    app.log.error(error, 'Graceful shutdown failed');
    process.exit(1);
  }
}

process.once('SIGINT', () => void gracefulShutdown('SIGINT'));
process.once('SIGTERM', () => void gracefulShutdown('SIGTERM'));
process.once('uncaughtException', (error) => {
  app.log.fatal(error, 'Uncaught exception');
  void gracefulShutdown('uncaughtException', 1);
});
process.once('unhandledRejection', (reason) => {
  app.log.fatal({ reason }, 'Unhandled promise rejection');
  void gracefulShutdown('unhandledRejection', 1);
});

async function main() {
  try {
    await app.listen({ port: env.PORT, host: '0.0.0.0' });
    app.log.info({ port: env.PORT }, 'Server listening');
  } catch (error) {
    app.log.fatal(error, 'Server failed to start');
    await prismaBase.$disconnect();
    process.exit(1);
  }
}

void main();
