"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.redisClient = void 0;
exports.connectRedis = connectRedis;
const ioredis_1 = __importDefault(require("ioredis"));
const env_1 = require("./env");
let redisClient;
if (env_1.env.REDIS_URL) {
    exports.redisClient = redisClient = new ioredis_1.default(env_1.env.REDIS_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: null,
        retryStrategy(times) {
            if (times > 10)
                return null;
            return Math.min(times * 50, 2000);
        },
    });
    redisClient.on('error', (err) => console.error('❌ Redis Client Error', err));
    redisClient.on('connect', () => console.log('✅ Connected to Redis'));
}
else {
    console.warn('⚠️ REDIS_URL not provided. Redis features will be disabled/in-memory.');
}
async function connectRedis() {
    if (redisClient && redisClient.status !== 'ready' && redisClient.status !== 'connecting') {
        await redisClient.connect();
    }
    return redisClient;
}
