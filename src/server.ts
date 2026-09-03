import 'dotenv/config';
import { app } from './app';
import { env } from './config/env';
import { prismaBase } from './shared/plugins/prisma';
import {
  startBookingReminders,
  stopBookingReminders,
} from './modules/bookings/jobs/booking-reminder.job';
import {
  startSubscriptionSweep,
  stopSubscriptionSweep,
} from './modules/tenants/jobs/subscription-sweep.job';
import { setVapid } from './modules/push/push.service';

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
    // Antes do Prisma: o worker pode estar no meio de um envio que consulta o
    // banco, e fechar a conexão embaixo dele geraria erro no shutdown.
    await stopBookingReminders();
    stopSubscriptionSweep();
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

    // Depois do listen: se a fila não subir (Redis fora), o servidor continua
    // atendendo. Lembrete é acessório; agendar não pode depender dele.
    startBookingReminders(app.log);

    // Suspende quem passou da carência. Não depende de Redis: é um intervalo no
    // próprio processo, porque o fim da tolerância é tempo passando, não evento.
    startSubscriptionSweep(app.log);

    // Configura o VAPID para as notificações push do painel. No-op com aviso se
    // as chaves faltarem — push é acessório e não pode impedir o boot.
    setVapid(app.log);
  } catch (error) {
    app.log.fatal(error, 'Server failed to start');
    await prismaBase.$disconnect();
    process.exit(1);
  }
}

void main();
