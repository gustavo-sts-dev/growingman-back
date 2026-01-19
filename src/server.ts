import mongoose from 'mongoose';
import { app } from './app';
import { env } from './config/env';
import { connectDB } from './config/db';

async function main() {
  await connectDB();

  try {
    await app.listen({ port: env.PORT, host: '0.0.0.0' });
    console.log(`🚀 Server running on http://localhost:${env.PORT}`);
    console.log(`📚 Documentation on http://localhost:${env.PORT}/docs`);

    const gracefulShutdown = async (signal: string) => {
      console.log(`Received ${signal}. Shutting down gracefully...`);
      await app.close();
      await mongoose.connection.close();
      console.log('Database connection closed.');
      process.exit(0);
    };

    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

main();
