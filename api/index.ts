import { app } from '../src/app';
import { connectDB } from '../src/config/db';

// Cache database connection
let isDbConnected = false;

export default async function handler(req: any, res: any) {
  try {
    // Debug: Manually handling connection errors
    if (!isDbConnected) {
      console.log('Connecting to DB...');
      await connectDB();
      isDbConnected = true;
      console.log('DB Connected!');
    }

    await app.ready();
    app.server.emit('request', req, res);
  } catch (error: any) {
    console.error('CRITICAL SERVER ERROR:', error);

    // Ensure JSON response
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Access-Control-Allow-Origin', '*'); // Allow viewing error in browser

    res.end(JSON.stringify({
      error: 'Internal Server Error',
      message: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
    }));
  }
}
