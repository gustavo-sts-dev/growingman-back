"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.connectDB = connectDB;
const mongoose_1 = __importDefault(require("mongoose"));
const env_1 = require("./env");
// Cache the connection promise for serverless environments
let cachedPromise = null;
async function connectDB() {
    if (cachedPromise) {
        return cachedPromise;
    }
    try {
        const opts = {
            bufferCommands: false,
        };
        cachedPromise = mongoose_1.default.connect(env_1.env.MONGODB_URI, opts);
        await cachedPromise;
        console.log('✅ Connected to MongoDB');
        return cachedPromise;
    }
    catch (error) {
        console.error('❌ MongoDB connection error:', error);
        process.exit(1);
    }
}
