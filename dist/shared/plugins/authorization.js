"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.authorizationPlugin = void 0;
const fastify_plugin_1 = __importDefault(require("fastify-plugin"));
/**
 * Plugin de autorização baseado em roles (RBAC)
 *
 * Verifica se o usuário autenticado possui uma das roles permitidas
 * para acessar o recurso.
 *
 * Uso:
 * app.get('/admin-only', {
 *   onRequest: [app.authenticate, app.authorize(['admin'])]
 * }, handler);
 */
exports.authorizationPlugin = (0, fastify_plugin_1.default)(async (app) => {
    app.decorate('authorize', (allowedRoles) => {
        return async (request, reply) => {
            try {
                // Verificar se o usuário está autenticado
                if (!request.user) {
                    return reply.status(401).send({
                        message: 'Usuário não autenticado',
                        code: 'UNAUTHORIZED'
                    });
                }
                const userRole = request.user.role;
                // Verificar se o usuário possui uma das roles permitidas
                if (!allowedRoles.includes(userRole)) {
                    return reply.status(403).send({
                        message: 'Acesso negado. Você não tem permissão para acessar este recurso.',
                        code: 'FORBIDDEN',
                        requiredRoles: allowedRoles,
                        userRole: userRole
                    });
                }
                // Usuário autorizado, continuar
            }
            catch (err) {
                return reply.status(500).send({
                    message: 'Erro ao verificar autorização',
                    code: 'AUTHORIZATION_ERROR'
                });
            }
        };
    });
});
