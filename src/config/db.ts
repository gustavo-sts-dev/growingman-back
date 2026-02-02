import mongoose from 'mongoose';
import { env } from './env';


let cachedPromise: Promise<typeof mongoose> | null = null;

export async function connectDB() {
  if (cachedPromise && mongoose.connection.readyState === 1) {
    return cachedPromise;
  }

  try {
    const opts = {
      bufferCommands: false,
      serverSelectionTimeoutMS: 5000
    };

    cachedPromise = mongoose.connect(env.MONGODB_URI, opts);
    await cachedPromise;
    console.log('✅ Connected to MongoDB');
    return cachedPromise;
  } catch (error) {
    console.error('❌ MongoDB connection error:', error);
    throw error;
  }
}
