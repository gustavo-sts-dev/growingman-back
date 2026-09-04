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
import { dashboardRoutes } from './modules/dashboard/routes';
import { paymentRoutes } from './modules/payments/routes';
import { mpOAuthRoutes, mpOAuthShortCallbackRoute } from './modules/payments/mp-oauth.routes';
import { tenantRoutes } from './modules/tenants/routes';
import { adminRoutes } from './modules/admin/routes';
import { financeRoutes } from './modules/finance/routes';
import { crmRoutes } from './modules/crm/routes/crm.routes';
import { uploadRoutes } from './modules/uploads/routes';
import { errorHandler } from './shared/errors/errorHandler';
import { authPlugin } from './shared/plugins/auth';
import { authorizationPlugin } from './shared/plugins/authorization';
import { setupRateLimit } from './config/rate-limit';
import { prismaBase } from './shared/plugins/prisma';
import { zapiWebhookRoutes } from './modules/notifications/routes';
import { pushRoutes } from './modules/push/routes';
import { whatsappRoutes } from './modules/whatsapp/routes';
import { aiRoutes } from './modules/ai/routes';
import { jsonBodyParser } from './shared/plugins/json-body-parser';

export const app = fastify({
  logger: {
    enabled: true,
    level: env.LOG_LEVEL,
  },
  trustProxy: true,
  // Toda rota recebe só JSON pequeno: as imagens sobem direto para o R2 via URL
  // assinada, então o backend nunca vê um corpo grande legítimo. 256 KB é folga
  // larga para o maior payload real (o layout do site) e evita que alguém gaste
  // memória/CPU do servidor mandando megabytes que seriam descartados adiante.
  bodyLimit: 256 * 1024,
}).withTypeProvider<ZodTypeProvider>();

app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);

// Corpo JSON vazio vale como `{}` — ver jsonBodyParser para o porquê.
app.addContentTypeParser('application/json', { parseAs: 'string' }, jsonBodyParser);


app.get('/', async () => {
  return { status: 'ok', version: 'v3', env: env.NODE_ENV };
});

app.get('/health/live', async () => ({
  status: 'ok',
  uptime: Math.floor(process.uptime()),
}));

app.get('/health/ready', async (_request, reply) => {
  try {
    await prismaBase.$queryRaw`SELECT 1`;
    return { status: 'ready' };
  } catch (error) {
    app.log.error(error, 'Readiness check failed');
    return reply.code(503).send({ status: 'not_ready' });
  }
});

const allowedOrigins = env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(',').map((origin: string) => origin.trim()) : [];

// Em desenvolvimento, libera qualquer origem da rede local (IP privado) para
// permitir acesso pelo celular sem precisar listar cada IP manualmente.
// Em produção, mantém a allowlist estrita de ALLOWED_ORIGINS.
const isPrivateNetworkOrigin = (origin: string): boolean =>
  /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/.test(origin);

app.register(cors, {
  origin: (origin, callback) => {
    if (!origin) {
      callback(null, true);
      return;
    }

    const allowed =
      allowedOrigins.includes(origin) ||
      (env.NODE_ENV !== 'production' && isPrivateNetworkOrigin(origin));

    if (allowed) {
      callback(null, true);
    } else {
      callback(new Error(`Not allowed by CORS`), false);
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-requested-with'],
  exposedHeaders: ['Content-Range', 'X-Content-Range', 'X-Total-Count', 'X-Total-Pages', 'X-Page', 'X-Limit'],
  maxAge: 86400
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
      // SEC: Removido 'unsafe-inline' do scriptSrc (XSS vector).
      // Se precisar de scripts inline, usar nonce ou hash específico.
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: [
        "'self'",
        "https://growingman-style-backend.vercel.app",
        "https://www.growingman-style.com.br",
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
  // HSTS força HTTPS. Em dev acessamos via http://IP-da-rede (sem TLS), então o
  // navegador (sobretudo no celular) pode recusar/forçar https inexistente e
  // quebrar as requisições. Habilita HSTS apenas em produção.
  hsts: env.NODE_ENV === "production"
    ? { maxAge: 31536000, includeSubDomains: true, preload: true }
    : false,
  noSniff: true,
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
        title: 'Growingman Barbearia API',
        description: 'API documentation for Growingman Barbearia',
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

// ── Route Registration ──────────────────────────────────────────────────────
app.register(tenantRoutes, { prefix: '/api/tenants' });
// Painel da plataforma (cross-tenant, restrito a SUPERADMIN).
app.register(adminRoutes, { prefix: '/api/admin' });
app.register(authRoutes, { prefix: '/api/auth' });
app.register(serviceRoutes, { prefix: '/api/services' });
app.register(barberRoutes, { prefix: '/api/barbers' });
app.register(bookingRoutes, { prefix: '/api/bookings' });
app.register(dashboardRoutes, { prefix: '/api/dashboard' });
app.register(financeRoutes, { prefix: '/api/finance' });
app.register(crmRoutes, { prefix: '/api/crm' });
app.register(uploadRoutes, { prefix: '/api/uploads' });
app.register(pushRoutes, { prefix: '/api/push' });
app.register(whatsappRoutes, { prefix: '/api/whatsapp' });
app.register(aiRoutes, { prefix: '/api/ai' });
app.register(mpOAuthRoutes, { prefix: '/api/payments/mp' });
// Sem prefixo: o callback do MP também atende em /mp-callback (URL curta, para
// caber no campo de redirect URI do painel do Mercado Pago).
app.register(mpOAuthShortCallbackRoute);
app.register(paymentRoutes, { prefix: '/api/webhooks' });
app.register(zapiWebhookRoutes, { prefix: '/api/webhooks' });

app.setErrorHandler(errorHandler);
