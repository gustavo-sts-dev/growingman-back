"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.authController = exports.AuthController = void 0;
const auth_service_1 = require("../services/auth.service");
const env_1 = require("../../../config/env");
class AuthController {
    constructor() {
        this.login = async (req, reply) => {
            try {
                const authService = new auth_service_1.AuthService(req.server);
                const userAgent = req.headers['user-agent'] || 'Unknown';
                const ipAddress = req.ip;
                const result = await authService.login(req.body, userAgent, ipAddress);
                this.setCookies(reply, result.token, result.refreshToken);
                return reply.send({
                    user: result.user
                });
            }
            catch (error) {
                console.error('❌ Login error:', error);
                throw error;
            }
        };
        this.register = async (req, reply) => {
            const authService = new auth_service_1.AuthService(req.server);
            const userAgent = req.headers['user-agent'] || 'Unknown';
            const ipAddress = req.ip;
            const result = await authService.register(req.body, userAgent, ipAddress);
            this.setCookies(reply, result.accessToken, result.refreshToken);
            return reply.code(201).send({
                user: result.barber
            });
        };
        this.refresh = async (req, reply) => {
            const authService = new auth_service_1.AuthService(req.server);
            let refreshToken = req.cookies.refreshToken;
            if (!refreshToken) {
                refreshToken = req.body?.refreshToken;
            }
            if (!refreshToken) {
                return reply.code(401).send({ message: 'Refresh token missing' });
            }
            const userAgent = req.headers['user-agent'] || 'Unknown';
            const ipAddress = req.ip;
            const result = await authService.refresh(refreshToken, userAgent, ipAddress);
            this.setCookies(reply, result.token, result.refreshToken);
            return reply.send({ message: 'Token refreshed' });
        };
        this.logout = async (req, reply) => {
            const authService = new auth_service_1.AuthService(req.server);
            const token = req.cookies.accessToken;
            if (token) {
                await authService.logout(token);
            }
            reply.clearCookie('accessToken');
            reply.clearCookie('refreshToken');
            return reply.code(204).send();
        };
        this.checkAdminExists = async (req, reply) => {
            const authService = new auth_service_1.AuthService(req.server);
            const result = await authService.checkAdminExists();
            return reply.send(result);
        };
        this.changePassword = async (req, reply) => {
            const authService = new auth_service_1.AuthService(req.server);
            const userId = req.user.id;
            const { currentPassword, newPassword } = req.body;
            await authService.changePassword(userId, currentPassword, newPassword);
            return reply.send({ message: 'Password updated' });
        };
        this.me = async (req, reply) => {
            return reply.send(req.user);
        };
    }
    setCookies(reply, accessToken, refreshToken) {
        reply.setCookie('accessToken', accessToken, {
            path: env_1.env.COOKIE_PATH,
            httpOnly: env_1.env.COOKIE_HTTP_ONLY,
            secure: env_1.env.COOKIE_SECURE,
            sameSite: env_1.env.COOKIE_SAME_SITE,
            maxAge: 15 * 60
        });
        reply.setCookie('refreshToken', refreshToken, {
            path: env_1.env.COOKIE_PATH,
            httpOnly: env_1.env.COOKIE_HTTP_ONLY,
            secure: env_1.env.COOKIE_SECURE,
            sameSite: env_1.env.COOKIE_SAME_SITE,
            maxAge: 7 * 24 * 60 * 60
        });
    }
}
exports.AuthController = AuthController;
exports.authController = new AuthController();
