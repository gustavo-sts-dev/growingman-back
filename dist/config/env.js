"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.env = void 0;
const zod_1 = __importDefault(require("zod"));
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
const envSchema = zod_1.default.object({
    PORT: zod_1.default.coerce.number().default(3333),
    MONGODB_URI: zod_1.default.url(),
    JWT_SECRET: zod_1.default.string().min(1),
    NODE_ENV: zod_1.default.enum(['development', 'production', 'test']).default('development'),
    ALLOWED_ORIGINS: zod_1.default.string().default('http://localhost:5173'),
    COOKIE_SAME_SITE: zod_1.default.enum(['lax', 'strict', 'none']).default('lax'),
    COOKIE_SECURE: zod_1.default.coerce.boolean().default(false),
    COOKIE_HTTP_ONLY: zod_1.default.coerce.boolean().default(true),
    COOKIE_PATH: zod_1.default.string().default('/'),
    REDIS_URL: zod_1.default.string(),
});
const _env = envSchema.safeParse(process.env);
if (!_env.success) {
    console.error('❌ Invalid environment variables', _env.error.format());
}
exports.env = _env.success ? _env.data : process.env;
