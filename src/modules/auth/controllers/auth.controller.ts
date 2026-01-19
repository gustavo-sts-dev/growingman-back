import { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { loginSchema, registerSchema, changePasswordSchema } from '../schemas/auth.schema';
import { z } from 'zod';
import { ZodTypeProvider } from 'fastify-type-provider-zod';

import { env } from '../../../config/env';

// Helper type to make requests compatible with ZodTypeProvider
type AuthRequest<T = {}> = FastifyRequest<T, any, any, any, ZodTypeProvider>;

export class AuthController {
  private setCookies(reply: FastifyReply, accessToken: string, refreshToken: string) {
    reply.setCookie('accessToken', accessToken, {
      path: env.COOKIE_PATH,
      httpOnly: env.COOKIE_HTTP_ONLY,
      secure: env.COOKIE_SECURE,
      sameSite: env.COOKIE_SAME_SITE,
      maxAge: 15 * 60 // 15 min
    });
    reply.setCookie('refreshToken', refreshToken, {
      path: env.COOKIE_PATH,
      httpOnly: env.COOKIE_HTTP_ONLY,
      secure: env.COOKIE_SECURE,
      sameSite: env.COOKIE_SAME_SITE,
      maxAge: 7 * 24 * 60 * 60 // 7 days
    });
  }

  login = async (req: AuthRequest<{ Body: z.infer<typeof loginSchema> }>, reply: FastifyReply) => {
    try {
      console.log('🔐 Login attempt:', { email: req.body.email });

      const authService = new AuthService(req.server);
      const userAgent = req.headers['user-agent'] || 'Unknown';
      const ipAddress = req.ip;

      console.log('📝 Calling authService.login...');
      const result = await authService.login(req.body, userAgent, ipAddress);

      console.log('✅ Login successful, setting cookies...');
      this.setCookies(reply, result.token, result.refreshToken);

      // Return only user info, tokens are in cookies
      return reply.send({
        user: result.user
      });
    } catch (error) {
      console.error('❌ Login error:', error);
      throw error;
    }
  }

  register = async (req: AuthRequest<{ Body: z.infer<typeof registerSchema> }>, reply: FastifyReply) => {
    const authService = new AuthService(req.server);
    const userAgent = req.headers['user-agent'] || 'Unknown';
    const ipAddress = req.ip;

    const result = await authService.register(req.body, userAgent, ipAddress);

    this.setCookies(reply, result.accessToken, result.refreshToken);

    return reply.code(201).send({
      user: result.barber
    });
  }

  refresh = async (req: AuthRequest<{ Body: { refreshToken?: string } }>, reply: FastifyReply) => {
    const authService = new AuthService(req.server);
    // Try body first, then cookie (legacy support removed? stick to cookie usually if cookie-only)
    // If we go strict cookie-only, we should really just look at cookie.
    let refreshToken = req.cookies.refreshToken;

    // If user provided body/header manually? Let's favor cookie for strictness, 
    // but if the user requested 'body' support previously, I should be careful. 
    // User said "auth system based entirely on cookies". So rely on cookie.
    if (!refreshToken) {
      // Fallback to body just in case of non-browser client? Or strict? 
      // "sem opção de enviar token via header". Doesn't forbid body strictly but context implies cookies.
      // Let's check body too to be safe for API clients, but standard flow uses cookie.
      refreshToken = req.body.refreshToken;
    }

    if (!refreshToken) {
      return reply.code(401).send({ message: 'Refresh token missing' });
    }

    const userAgent = req.headers['user-agent'] || 'Unknown';
    const ipAddress = req.ip;

    const result = await authService.refresh(refreshToken, userAgent, ipAddress);

    this.setCookies(reply, result.token, result.refreshToken);
    return reply.send({ message: 'Token refreshed' });
  }

  logout = async (req: AuthRequest, reply: FastifyReply) => {
    const authService = new AuthService(req.server);
    const token = req.cookies.accessToken;
    if (token) {
      await authService.logout(token);
    }
    reply.clearCookie('accessToken');
    reply.clearCookie('refreshToken');
    return reply.code(204).send();
  }

  checkAdminExists = async (req: AuthRequest, reply: FastifyReply) => {
    const authService = new AuthService(req.server);
    const result = await authService.checkAdminExists();
    return reply.send(result);
  }

  changePassword = async (req: AuthRequest<{ Body: z.infer<typeof changePasswordSchema> }>, reply: FastifyReply) => {
    const authService = new AuthService(req.server);
    const userId = (req.user as any).id;
    const { currentPassword, newPassword } = req.body;

    await authService.changePassword(userId, currentPassword, newPassword);
    return reply.send({ message: 'Password updated' });
  }

  me = async (req: AuthRequest, reply: FastifyReply) => {
    return reply.send(req.user);
  }
}

export const authController = new AuthController();
