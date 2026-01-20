import fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import { serializerCompiler, validatorCompiler, jsonSchemaTransform, ZodTypeProvider } from 'fastify-type-provider-zod';
import { env } from './config/env';
import { serviceRoutes } from './modules/services/routes';
import { barberRoutes } from './modules/barbers/routes';
import { bookingRoutes } from './modules/bookings/routes';
import { authRoutes } from './modules/auth/routes';
import { reviewRoutes } from './modules/reviews/routes';
import { settingRoutes } from './modules/settings/routes';
import { dashboardRoutes } from './modules/dashboard/routes';
import { auditLogRoutes } from './modules/audit-logs/routes';
import { errorHandler } from './shared/errors/errorHandler';
import { authPlugin } from './shared/plugins/auth';
import { authorizationPlugin } from './shared/plugins/authorization';
import { setupRateLimit } from './config/rate-limit';

export const app = fastify().withTypeProvider<ZodTypeProvider>();

// Type Provider Setup
app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);

// Debug Route
app.get('/', async () => {
  console.log('Health check hit!');
  return { status: 'ok', version: 'debug-v3', env: env.NODE_ENV };
});

// Plugins
// CORS - Configuração segura com validação de origem
const envAllowed = env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(',').map(origin => origin.trim()) : [];
const allowedOrigins = [
  ...envAllowed,
  'https://icon-frontend-v2.vercel.app', // URL Principal
  'https://icon-barbearia.vercel.app'    // URL Alternativa
];

console.log('Allowed Origins:', allowedOrigins);

app.register(cors, {
  origin: (origin, callback) => {
    // Permitir requisições sem origin (como ferramentas server-side) APENAS em desenvolvimento
    if (!origin) {
      if (env.NODE_ENV === 'development') {
        callback(null, true);
        return;
      } else {
        // Em produção, negar requisições sem origem (segurança)
        // Mas se for o próprio backend chamando a si mesmo (SSR loop), pode ser necessário permitir
        callback(new Error('Not allowed by CORS (No Origin)'), false);
        return;
      }
    }

    // Validar se a origem está na lista permitida
    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      console.error(`Blocked CORS Origin: ${origin}`);
      callback(new Error(`Not allowed by CORS: ${origin}`), false);
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-requested-with'],
  exposedHeaders: ['Content-Range', 'X-Content-Range'],
  maxAge: 86400 // 24 horas
});

// Helmet - Segurança com CSP (Restaurada e Ajustada)
app.register(helmet, {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://cdnjs.cloudflare.com"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"], // Imagens externas permitidas (ex: avatares)
      connectSrc: ["'self'", "https://icon-backend-v2.vercel.app"], // Ajuste para sua API
      fontSrc: ["'self'", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: ["'self'", "https://maps.google.com/", "https://www.google.com/"], // Apenas Google Maps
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

app.register(import('@fastify/jwt'), {
  secret: env.JWT_SECRET,
});

app.register(import('@fastify/cookie'), {
  secret: env.JWT_SECRET, // Use strong secret for signed cookies
  hook: 'onRequest',
  parseOptions: {}
});

app.register(authPlugin);
app.register(authorizationPlugin);

// Rate Limiting
// Rate Limiting - Disabled for Debug
// app.register(setupRateLimit);

/* Swagger Disabled for Debug
if (env.NODE_ENV !== 'production') {
  app.register(fastifySwagger, {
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
    transform: jsonSchemaTransform, // Ensure this is enabled for Zod integration if needed, usually passed here
  });

  });

  app.register(fastifySwaggerUi, {
    routePrefix: '/docs',
  });
} 
*/

// Routes
app.register(authRoutes, { prefix: '/api/auth' });
app.register(serviceRoutes, { prefix: '/api/services' });
app.register(barberRoutes, { prefix: '/api/barbers' });
app.register(bookingRoutes, { prefix: '/api/bookings' });
app.register(reviewRoutes, { prefix: '/api/reviews' });
app.register(settingRoutes, { prefix: '/api/settings' });
app.register(dashboardRoutes, { prefix: '/api/dashboard' });
app.register(auditLogRoutes, { prefix: '/api/audit-logs' });

// Error Handler
app.setErrorHandler(errorHandler);
