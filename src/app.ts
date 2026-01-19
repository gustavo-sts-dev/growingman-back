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

export const app = fastify().withTypeProvider<ZodTypeProvider>();

// Type Provider Setup
app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);

// Plugins
app.register(cors, {
  origin: env.ALLOWED_ORIGINS.split(',').map(origin => origin.trim()), // Allow origins from env
  credentials: true
});

app.register(helmet);

app.register(import('@fastify/jwt'), {
  secret: env.JWT_SECRET,
});

app.register(import('@fastify/cookie'), {
  secret: env.JWT_SECRET, // Use strong secret for signed cookies
  hook: 'onRequest',
  parseOptions: {}
});

app.register(authPlugin);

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

  app.register(fastifySwaggerUi, {
    routePrefix: '/docs',
  });
}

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
