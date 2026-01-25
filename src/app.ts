import fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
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

export const app = fastify({
  logger: {
    enabled: true,
    level: env.NODE_ENV === "production" ? "error" : "info",
  },
  trustProxy: true,
}).withTypeProvider<ZodTypeProvider>();

app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);


app.get('/', async () => {
  console.log('Health check hit!');
  return { status: 'ok', version: 'v3', env: env.NODE_ENV };
});

const allowedOrigins = env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(',').map((origin: string) => origin.trim()) : [];

app.register(cors, {
  origin: (origin, callback) => {
    if (!origin) {
      callback(null, true);
      return;
    }

    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      console.error(`Blocked CORS Origin: ${origin}`);
      callback(new Error(`Not allowed by CORS`), false);
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-requested-with'],
  exposedHeaders: ['Content-Range', 'X-Content-Range'],
  maxAge: 86400 // 24 horas
});

app.register(helmet, {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: [
        "'self'",
        "'unsafe-inline'",
        "https://fonts.googleapis.com",
        "https://cdnjs.cloudflare.com",
      ],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: [
        "'self'",
        "https://icon-style-backend.vercel.app",
        "https://www.icon-style.com.br",
      ],
      fontSrc: [
        "'self'",
        "https://fonts.gstatic.com",
        "https://cdnjs.cloudflare.com",
      ],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: [
        "'self'",
        "https://maps.google.com/",
        "https://www.google.com/",
      ],
    },
  },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: "cross-origin" },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true,
  },
  noSniff: true,
  xssFilter: true,
  hidePoweredBy: true,
  frameguard: {
    action: "deny",
  },
});

app.register(import('@fastify/jwt'), {
  secret: env.JWT_SECRET,
});

app.register(import('@fastify/cookie'), {
  secret: env.JWT_SECRET,
  hook: 'onRequest',
  parseOptions: {}
});

app.register(authPlugin);
app.register(authorizationPlugin);

app.register(setupRateLimit);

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
      }
    },
  });

  app.register(fastifySwaggerUi, {
    routePrefix: '/docs',
  });
}

app.register(authRoutes, { prefix: '/api/auth' });
app.register(serviceRoutes, { prefix: '/api/services' });
app.register(barberRoutes, { prefix: '/api/barbers' });
app.register(bookingRoutes, { prefix: '/api/bookings' });
app.register(reviewRoutes, { prefix: '/api/reviews' });
app.register(settingRoutes, { prefix: '/api/settings' });
app.register(dashboardRoutes, { prefix: '/api/dashboard' });
app.register(auditLogRoutes, { prefix: '/api/audit-logs' });

app.setErrorHandler(errorHandler);
