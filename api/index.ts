import { app } from '../src/app';
import { connectDB } from '../src/config/db';

// Cache database connection
let isDbConnected = false;

export default async function handler(req: any, res: any) {
  if (!isDbConnected) {
    await connectDB();
    isDbConnected = true;
  }

  await app.ready();
  app.server.emit('request', req, res);
}
