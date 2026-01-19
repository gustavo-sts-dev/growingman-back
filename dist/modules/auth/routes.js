"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.authRoutes = authRoutes;
const auth_controller_1 = require("./controllers/auth.controller");
const auth_schema_1 = require("./schemas/auth.schema");
async function authRoutes(app) {
    app.withTypeProvider().post('/login', {
        config: {
            rateLimit: {
                max: 5,
                timeWindow: '15 minutes'
            }
        },
        schema: {
            tags: ['Auth'],
            summary: 'User login',
            body: auth_schema_1.loginSchema,
            response: {
                200: auth_schema_1.loginResponseSchema
            }
        }
    }, auth_controller_1.authController.login);
    app.withTypeProvider().post('/refresh', {
        schema: {
            tags: ['Auth'],
            summary: 'Refresh access token',
            body: auth_schema_1.refreshTokenSchema,
            response: {
                200: auth_schema_1.refreshResponseSchema
            }
        }
    }, auth_controller_1.authController.refresh);
    app.withTypeProvider().post('/logout', {
        onRequest: [app.authenticate],
        schema: {
            tags: ['Auth'],
            summary: 'User logout',
            security: [{ bearerAuth: [] }]
        }
    }, auth_controller_1.authController.logout);
    app.withTypeProvider().post('/register', {
        config: {
            rateLimit: {
                max: 3,
                timeWindow: '1 hour'
            }
        },
        schema: {
            tags: ['Auth'],
            summary: 'Register new barber',
            body: auth_schema_1.registerSchema,
            response: {
                201: auth_schema_1.loginResponseSchema // Uses same response as login (user + tokens)
            }
        }
    }, auth_controller_1.authController.register);
    app.withTypeProvider().get('/check-admin', {
        schema: {
            tags: ['Auth'],
            summary: 'Check if an admin exists',
            response: {
                200: auth_schema_1.checkAdminExistsResponseSchema
            }
        }
    }, auth_controller_1.authController.checkAdminExists);
    app.withTypeProvider().post('/change-password', {
        onRequest: [app.authenticate],
        config: {
            rateLimit: {
                max: 3,
                timeWindow: '1 hour'
            }
        },
        schema: {
            tags: ['Auth'],
            summary: 'Change password',
            body: auth_schema_1.changePasswordSchema,
            security: [{ bearerAuth: [] }]
        }
    }, auth_controller_1.authController.changePassword);
    app.withTypeProvider().get('/me', {
        onRequest: [app.authenticate],
        schema: {
            tags: ['Auth'],
            summary: 'Get current user info',
            security: [{ bearerAuth: [] }]
        }
    }, auth_controller_1.authController.me);
}
