import 'dotenv/config';
import { app } from './app';
import { env } from './config/env';
import { prismaBase } from './shared/plugins/prisma';

async function main() {
  try {
    await app.listen({ port: env.PORT, host: '0.0.0.0' });
    console.log(`🚀 Server running on http://localhost:${env.PORT}`);
    console.log(`📚 Documentation on http://localhost:${env.PORT}/docs`);

    const gracefulShutdown = async (signal: string) => {
      console.log(`Received ${signal}. Shutting down gracefully...`);
      await app.close();
      await prismaBase.$disconnect();
      console.log('Database connection closed.');
      process.exit(0);
    };

    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

    // Captura rejeições não tratadas para evitar crashes silenciosos.
    process.on('unhandledRejection', (reason) => {
      app.log.error(reason, 'Unhandled promise rejection');
    });

  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

main();