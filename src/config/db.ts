import mongoose from 'mongoose';
import { env } from './env';

// Cache the connection promise for serverless environments
let cachedPromise: Promise<typeof mongoose> | null = null;

export async function connectDB() {
  if (cachedPromise) {
    return cachedPromise;
  }

  try {
    const opts = {
      bufferCommands: false,
    };

    cachedPromise = mongoose.connect(env.MONGODB_URI, opts);
    await cachedPromise;
    console.log('✅ Connected to MongoDB');
    return cachedPromise;
  } catch (error) {
    console.error('❌ MongoDB connection error:', error);
    process.exit(1);
  }
}
