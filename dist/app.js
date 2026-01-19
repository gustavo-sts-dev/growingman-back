"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.app = void 0;
const fastify_1 = __importDefault(require("fastify"));
const cors_1 = __importDefault(require("@fastify/cors"));
const helmet_1 = __importDefault(require("@fastify/helmet"));
const swagger_1 = __importDefault(require("@fastify/swagger"));
const swagger_ui_1 = __importDefault(require("@fastify/swagger-ui"));
const fastify_type_provider_zod_1 = require("fastify-type-provider-zod");
const env_1 = require("./config/env");
const routes_1 = require("./modules/services/routes");
const routes_2 = require("./modules/barbers/routes");
const routes_3 = require("./modules/bookings/routes");
const routes_4 = require("./modules/auth/routes");
const routes_5 = require("./modules/reviews/routes");
const routes_6 = require("./modules/settings/routes");
const routes_7 = require("./modules/dashboard/routes");
const routes_8 = require("./modules/audit-logs/routes");
const errorHandler_1 = require("./shared/errors/errorHandler");
const auth_1 = require("./shared/plugins/auth");
const authorization_1 = require("./shared/plugins/authorization");
const rate_limit_1 = require("./config/rate-limit");
exports.app = (0, fastify_1.default)().withTypeProvider();
// Type Provider Setup
exports.app.setValidatorCompiler(fastify_type_provider_zod_1.validatorCompiler);
exports.app.setSerializerCompiler(fastify_type_provider_zod_1.serializerCompiler);
// Plugins
// CORS - Configuração segura com validação de origem
const allowedOrigins = env_1.env.ALLOWED_ORIGINS.split(',').map(origin => origin.trim());
exports.app.register(cors_1.default, {
    origin: (origin, callback) => {
        // Permitir requisições sem origin (como Postman, curl, etc) apenas em desenvolvimento
        if (!origin && env_1.env.NODE_ENV === 'development') {
            callback(null, true);
            return;
        }
        // Validar se a origem está na lista permitida
        if (origin && allowedOrigins.includes(origin)) {
            callback(null, true);
        }
        else {
            callback(new Error('Not allowed by CORS'), false);
        }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: ['Content-Range', 'X-Content-Range'],
    maxAge: 86400 // 24 horas
});
// Helmet - Segurança com CSP
exports.app.register(helmet_1.default, {
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            scriptSrc: ["'self'"],
            imgSrc: ["'self'", 'data:', 'https:'],
            connectSrc: ["'self'"],
            fontSrc: ["'self'"],
            objectSrc: ["'none'"],
            mediaSrc: ["'self'"],
            frameSrc: ["'none'"],
        },
    },
    crossOriginEmbedderPolicy: false, // Desabilitar para permitir recursos externos
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    hsts: {
        maxAge: 31536000, // 1 ano
        includeSubDomains: true,
        preload: true
    },
    noSniff: true,
    xssFilter: true,
    hidePoweredBy: true,
    frameguard: {
        action: 'deny'
    }
});
exports.app.register(Promise.resolve().then(() => __importStar(require('@fastify/jwt'))), {
    secret: env_1.env.JWT_SECRET,
});
exports.app.register(Promise.resolve().then(() => __importStar(require('@fastify/cookie'))), {
    secret: env_1.env.JWT_SECRET, // Use strong secret for signed cookies
    hook: 'onRequest',
    parseOptions: {}
});
exports.app.register(auth_1.authPlugin);
exports.app.register(authorization_1.authorizationPlugin);
// Rate Limiting
exports.app.register(rate_limit_1.setupRateLimit);
if (env_1.env.NODE_ENV !== 'production') {
    exports.app.register(swagger_1.default, {
        openapi: {
            info: {
                title: 'Icon Barbearia API',
                description: 'API documentation for Icon Barbearia',
                version: '1.0.0',
            },
            components: {
                securitySchemes: {
                    bearerAuth: {
                        type: 'http',
                        scheme: 'bearer',
                        bearerFormat: 'JWT',
                    },
                },
            },
        },
        transform: fastify_type_provider_zod_1.jsonSchemaTransform, // Ensure this is enabled for Zod integration if needed, usually passed here
    });
    exports.app.register(swagger_ui_1.default, {
        routePrefix: '/docs',
    });
}
// Routes
exports.app.register(routes_4.authRoutes, { prefix: '/api/auth' });
exports.app.register(routes_1.serviceRoutes, { prefix: '/api/services' });
exports.app.register(routes_2.barberRoutes, { prefix: '/api/barbers' });
exports.app.register(routes_3.bookingRoutes, { prefix: '/api/bookings' });
exports.app.register(routes_5.reviewRoutes, { prefix: '/api/reviews' });
exports.app.register(routes_6.settingRoutes, { prefix: '/api/settings' });
exports.app.register(routes_7.dashboardRoutes, { prefix: '/api/dashboard' });
exports.app.register(routes_8.auditLogRoutes, { prefix: '/api/audit-logs' });
// Error Handler
exports.app.setErrorHandler(errorHandler_1.errorHandler);
