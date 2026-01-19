"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = __importDefault(require("mongoose"));
const app_1 = require("./app");
const env_1 = require("./config/env");
const db_1 = require("./config/db");
async function main() {
    await (0, db_1.connectDB)();
    try {
        await app_1.app.listen({ port: env_1.env.PORT, host: '0.0.0.0' });
        console.log(`🚀 Server running on http://localhost:${env_1.env.PORT}`);
        console.log(`📚 Documentation on http://localhost:${env_1.env.PORT}/docs`);
        const gracefulShutdown = async (signal) => {
            console.log(`Received ${signal}. Shutting down gracefully...`);
            await app_1.app.close();
            await mongoose_1.default.connection.close();
            console.log('Database connection closed.');
            process.exit(0);
        };
        process.on('SIGINT', () => gracefulShutdown('SIGINT'));
        process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    }
    catch (err) {
        app_1.app.log.error(err);
        process.exit(1);
    }
}
main();
