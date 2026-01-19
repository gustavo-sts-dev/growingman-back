"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.setupRateLimit = setupRateLimit;
const rate_limit_1 = __importDefault(require("@fastify/rate-limit"));
/**
 * Configuração de rate limiting para rotas estratégicas
 *
 * Configuração global: 100 requisições por minuto
 *
 * Rotas com limites específicos (configurados diretamente nas rotas):
 * - /api/auth/login - 5 tentativas por 15 minutos
 * - /api/auth/register - 3 tentativas por hora
 * - /api/auth/change-password - 3 tentativas por hora
 * - /api/bookings (POST) - 10 agendamentos por hora
 */
async function setupRateLimit(app) {
    // Rate limit global (aplicado a todas as rotas, pode ser sobrescrito por rota)
    await app.register(rate_limit_1.default, {
        global: true,
        max: 100, // 100 requisições
        timeWindow: '1 minute', // por minuto
        errorResponseBuilder: () => ({
            statusCode: 429,
            error: 'Too Many Requests',
            message: 'Você excedeu o limite de requisições. Tente novamente em alguns instantes.'
        })
    });
}
