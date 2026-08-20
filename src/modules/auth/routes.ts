import { FastifyInstance } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import { authController } from './controllers/auth.controller';
import { loginSchema, loginResponseSchema, refreshTokenSchema, refreshResponseSchema, checkAdminExistsResponseSchema, registerSchema, changePasswordSchema, forgotPasswordSchema, resetPasswordSchema } from './schemas/auth.schema';

export async function authRoutes(app: FastifyInstance) {
  app.withTypeProvider<ZodTypeProvider>().post('/login', {
    config: {
      rateLimit: {
        max: 75,
        timeWindow: '15 minutes'
      }
    },
    schema: {
      tags: ['Auth'],
      summary: 'User login',
      body: loginSchema,
      response: {
        200: loginResponseSchema
      }
    }
  }, authController.login);

  app.withTypeProvider<ZodTypeProvider>().post('/refresh', {
    schema: {
      tags: ['Auth'],
      summary: 'Refresh access token', 
      response: {
        200: refreshResponseSchema
      }
    }
  }, authController.refresh);

  app.withTypeProvider<ZodTypeProvider>().post('/logout', {
    schema: {
      tags: ['Auth'],
      summary: 'User logout',
      security: [{ bearerAuth: [] }]
    }
  }, authController.logout);

  app.withTypeProvider<ZodTypeProvider>().post('/register', {
    config: {
      rateLimit: {
        max: 3,
        timeWindow: '1 hour'
      }
    },
    schema: {
      tags: ['Auth'],
      summary: 'Register new barber',
      body: registerSchema,
      response: {
        201: loginResponseSchema
      }
    }
  }, authController.register);

  app.withTypeProvider<ZodTypeProvider>().get('/check-admin', {
    schema: {
      tags: ['Auth'],
      summary: 'Check if an admin exists',
      response: {
        200: checkAdminExistsResponseSchema
      }
    }
  }, authController.checkAdminExists);

  app.withTypeProvider<ZodTypeProvider>().post('/change-password', {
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
      body: changePasswordSchema,
      security: [{ bearerAuth: [] }]
    }
  }, authController.changePassword);

  app.withTypeProvider<ZodTypeProvider>().get('/me', {
    onRequest: [app.authenticate],
    schema: {
      tags: ['Auth'],
      summary: 'Get current user info',
      security: [{ bearerAuth: [] }]
    }
  }, authController.me);

  app.withTypeProvider<ZodTypeProvider>().post('/forgot-password', {
    config: {
      rateLimit: {
        max: 3,
        timeWindow: '1 hour'
      }
    },
    schema: {
      tags: ['Auth'],
      summary: 'Request password reset email',
      body: forgotPasswordSchema,
    }
  }, authController.forgotPassword);

  app.withTypeProvider<ZodTypeProvider>().post('/reset-password', {
    config: {
      rateLimit: {
        max: 5,
        timeWindow: '15 minutes'
      }
    },
    schema: {
      tags: ['Auth'],
      summary: 'Reset password using token',
      body: resetPasswordSchema,
    }
  }, authController.resetPassword);

  // --- Customer Auth ---
  const { requestPinSchema, verifyPinSchema } = await import('./schemas/auth.schema');
  
  app.withTypeProvider<ZodTypeProvider>().post('/customer/request-pin', {
    config: {
      rateLimit: {
        max: 3,
        timeWindow: '5 minutes'
      }
    },
    schema: {
      tags: ['Auth', 'Customer'],
      summary: 'Request OTP pin via WhatsApp',
      body: requestPinSchema,
    }
  }, authController.requestPin);

  app.withTypeProvider<ZodTypeProvider>().post('/customer/verify-pin', {
    config: {
      rateLimit: {
        max: 5,
        timeWindow: '5 minutes'
      }
    },
    schema: {
      tags: ['Auth', 'Customer'],
      summary: 'Verify OTP pin and login',
      body: verifyPinSchema,
    }
  }, authController.verifyPin);
}
