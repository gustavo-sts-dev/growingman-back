"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.setupRateLimit = void 0;
const rate_limit_1 = __importDefault(require("@fastify/rate-limit"));
const fastify_plugin_1 = __importDefault(require("fastify-plugin"));
const redis_client_1 = require("./redis-client");
exports.setupRateLimit = (0, fastify_plugin_1.default)(async (app) => {
    if (redis_client_1.redisClient) {
        try {
            await (0, redis_client_1.connectRedis)();
        }
        catch (err) {
            console.error('Failed to connect to Redis for rate limiting:', err);
        }
    }
    await app.register(rate_limit_1.default, {
        global: true,
        max: 100,
        timeWindow: '1 minute',
        redis: redis_client_1.redisClient || null,
        errorResponseBuilder: () => ({
            statusCode: 429,
            error: 'Too Many Requests',
            message: 'Você excedeu o limite de requisições. Tente novamente em alguns instantes.'
        })
    });
});
