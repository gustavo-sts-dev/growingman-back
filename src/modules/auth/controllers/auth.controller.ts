import { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { barberRepository } from '../../barbers/repositories/barber.repository';
import { loginSchema, registerSchema, changePasswordSchema } from '../schemas/auth.schema';
import { z } from 'zod';

import { env } from '../../../config/env';

export class AuthController {
  private setCookies(
    reply: FastifyReply,
    accessToken: string,
    refreshToken: string,
  ) {
    const isProduction = env.NODE_ENV === "production";

    reply.setCookie("accessToken", accessToken, {
      path: env.COOKIE_PATH,
      httpOnly: env.COOKIE_HTTP_ONLY,
      secure: isProduction ? true : env.COOKIE_SECURE,
      sameSite: isProduction ? "lax" : env.COOKIE_SAME_SITE,
      maxAge: 15 * 60, // 15 minutos
    });
    reply.setCookie("refreshToken", refreshToken, {
      path: env.COOKIE_PATH,
      httpOnly: env.COOKIE_HTTP_ONLY,
      secure: isProduction ? true : env.COOKIE_SECURE,
      sameSite: isProduction ? "lax" : env.COOKIE_SAME_SITE,
      maxAge: 7 * 24 * 60 * 60, // 7 dias
    });
  }

  login = async (
    req: FastifyRequest<{ Body: z.infer<typeof loginSchema> }>,
    reply: FastifyReply,
  ) => {
    try {
      const authService = new AuthService(req.server);
      const userAgent = req.headers["user-agent"] || "Unknown";
      const ipAddress = req.ip;

      const result = await authService.login(
        req.body as z.infer<typeof loginSchema>,
        userAgent,
        ipAddress,
      );

      this.setCookies(reply, result.token, result.refreshToken);

      return reply.send({
        user: result.user,
      });
    } catch (error) {
      throw error;
    }
  };

  register = async (
    req: FastifyRequest<{ Body: z.infer<typeof registerSchema> }>,
    reply: FastifyReply,
  ) => {
    const authService = new AuthService(req.server);
    const userAgent = req.headers["user-agent"] || "Unknown";
    const ipAddress = req.ip;

    const result = await authService.register(
      req.body as z.infer<typeof registerSchema>,
      userAgent,
      ipAddress,
    );

    this.setCookies(reply, result.accessToken, result.refreshToken);

    return reply.code(201).send({
      user: result.barber,
    });
  };

  refresh = async (
    req: FastifyRequest<{ Body: { refreshToken?: string } }>,
    reply: FastifyReply,
  ) => {
    const authService = new AuthService(req.server);
    let refreshToken = req.cookies.refreshToken;

    if (!refreshToken) {
      refreshToken = (req.body as any)?.refreshToken;
    }

    if (!refreshToken) {
      return reply.code(401).send({ message: "Refresh token missing" });
    }

    const userAgent = req.headers["user-agent"] || "Unknown";
    const ipAddress = req.ip;

    const result = await authService.refresh(
      refreshToken,
      userAgent,
      ipAddress,
    );

    this.setCookies(reply, result.token, result.refreshToken);
    return reply.send({ message: "Token refreshed" });
  };

  logout = async (req: FastifyRequest, reply: FastifyReply) => {
    const authService = new AuthService(req.server);
    const token = req.cookies.accessToken;

    if (token) {
      await authService.logout(token).catch(() => { });
    }
    const isProduction = env.NODE_ENV === "production";
    const cookieOptions = {
      path: env.COOKIE_PATH,
      secure: isProduction ? true : env.COOKIE_SECURE,
      sameSite: isProduction ? "lax" as const : env.COOKIE_SAME_SITE,
      httpOnly: env.COOKIE_HTTP_ONLY,
      expires: new Date(0),
    };
    reply.setCookie("accessToken", "", cookieOptions);
    reply.setCookie("refreshToken", "", cookieOptions);

    return reply.code(204).send();
  };

  checkAdminExists = async (req: FastifyRequest, reply: FastifyReply) => {
    const authService = new AuthService(req.server);
    const result = await authService.checkAdminExists();
    return reply.send(result);
  };

  changePassword = async (req: FastifyRequest, reply: FastifyReply) => {
    const authService = new AuthService(req.server);
    const userId = (req.user as any).id;
    const { currentPassword, newPassword } = req.body as z.infer<
      typeof changePasswordSchema
    >;

    await authService.changePassword(userId, currentPassword, newPassword);
    return reply.send({ message: "Password updated" });
  };

  me = async (req: FastifyRequest, reply: FastifyReply) => {
    const userId = (req.user as any).id;

    const barber = await barberRepository.findById(userId);
    if (!barber) {
      return reply.code(404).send({ message: "User not found" });
    }
    return reply.send(barber);
  };
}

export const authController = new AuthController();
