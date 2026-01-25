import "tsconfig-paths/register";
import { app } from "../src/app";
import { connectDB } from "../src/config/db";

// Cache database connection
let isDbConnected = false;

export default async function handler(req: any, res: any) {
  try {
    // Debug: Manually handling connection errors
    if (!isDbConnected) {
      await connectDB();
      isDbConnected = true;
    }

    await app.ready();
    app.server.emit("request", req, res);
  } catch (error: any) {
    console.error("SERVER ERROR:", error);

    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");

    const isDev = process.env.NODE_ENV === "development";

    res.end(
      JSON.stringify({
        error: "Internal Server Error",
        message: isDev ? error.message : "System error",
        stack: isDev ? error.stack : undefined,
      }),
    );
  }
}
