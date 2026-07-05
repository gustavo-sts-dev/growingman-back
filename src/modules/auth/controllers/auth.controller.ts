import { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { prisma } from '../../../shared/plugins/prisma';
import { requireUserId } from '../../../shared/utils/require-tenant';

import { loginSchema, registerSchema, changePasswordSchema, requestPinSchema, verifyPinSchema, forgotPasswordSchema, resetPasswordSchema } from '../schemas/auth.schema';
import { z } from 'zod';

import { env } from '../../../config/env';

export class AuthController {
  /**
   * Opções compartilhadas dos cookies de auth.
   *
   * IMPORTANTE (cross-site): frontend (www.icon-style.com.br) e backend
   * (icon-style-backend.vercel.app) estão em domínios DIFERENTES. Cookies com
   * `SameSite=Lax` só são enviados em navegações top-level (GET), NUNCA em
   * requisições `fetch`/XHR cross-site — que é como o frontend fala com a API
   * (`credentials: "include"`). Forçar "lax" em produção quebrava o cookie
   * `refreshToken` (e o `accessToken`): o navegador salvava o cookie no login,
   * mas nunca o enviava de volta, então `/auth/refresh` sempre respondia 401
   * "Refresh token missing".
   *
   * Por isso respeitamos `env.COOKIE_SAME_SITE` (deve ser `none` em produção
   * para domínios cruzados) e forçamos `secure: true` sempre que `sameSite`
   * for `none`, pois o navegador exige `Secure` nesse caso.
   */
  private cookieOptions() {
    const isProduction = env.NODE_ENV === "production";
    const sameSite = env.COOKIE_SAME_SITE;
    const secure = sameSite === "none" ? true : (isProduction ? true : env.COOKIE_SECURE);

    return { sameSite, secure };
  }

  private setCookies(
    reply: FastifyReply,
    accessToken: string,
    refreshToken: string,
  ) {
    const { sameSite, secure } = this.cookieOptions();

    reply.setCookie("accessToken", accessToken, {
      path: env.COOKIE_PATH,
      httpOnly: env.COOKIE_HTTP_ONLY,
      secure,
      sameSite,
      maxAge: 15 * 60, // 15 minutos
    });
    reply.setCookie("refreshToken", refreshToken, {
      path: env.COOKIE_PATH,
      httpOnly: env.COOKIE_HTTP_ONLY,
      secure,
      sameSite,
      maxAge: 7 * 24 * 60 * 60, // 7 dias
    });
  }

  login = async (
    req: FastifyRequest<{ Body: z.infer<typeof loginSchema> }>,
    reply: FastifyReply,
  ) => {
    // Sem try/catch: o errorHandler global já captura e formata qualquer erro.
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
      token: result.token,
    });
  };

  register = async (
    req: FastifyRequest<{ Body: z.infer<typeof registerSchema> }>,
    reply: FastifyReply,
  ) => {
    const authService = new AuthService(req.server);

    // register ainda não implementado no service (Sprint 4). Mantém o contrato
    // da rota; o service lança 501 até a migração completa.
    const result = await authService.register();

    return reply.code(201).send({
      user: result,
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

    const result = await authService.refresh(refreshToken);

    this.setCookies(reply, result.token, result.refreshToken);
    return reply.send({ message: "Token refreshed", token: result.token });
  };

  logout = async (req: FastifyRequest, reply: FastifyReply) => {
    const authService = new AuthService(req.server);
    // Revoga o REFRESH token (é ele quem renova a sessão). Aceita cookie ou body.
    const refreshToken =
      req.cookies.refreshToken || (req.body as any)?.refreshToken;

    if (refreshToken) {
      await authService.logout(refreshToken).catch(() => { });
    }
    const { sameSite, secure } = this.cookieOptions();
    const cookieOptions = {
      path: env.COOKIE_PATH,
      secure,
      sameSite,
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
    const userId = requireUserId(req);
    const body = req.body as z.infer<typeof changePasswordSchema>;

    const result = await authService.changePassword(userId, body);
    return reply.send(result);
  };

  forgotPassword = async (req: FastifyRequest, reply: FastifyReply) => {
    const authService = new AuthService(req.server);
    const body = req.body as z.infer<typeof forgotPasswordSchema>;

    const result = await authService.forgotPassword(body);
    return reply.send(result);
  };

  resetPassword = async (req: FastifyRequest, reply: FastifyReply) => {
    const authService = new AuthService(req.server);
    const body = req.body as z.infer<typeof resetPasswordSchema>;

    const result = await authService.resetPassword(body);
    return reply.send(result);
  };

  me = async (req: FastifyRequest, reply: FastifyReply) => {
    const userId = requireUserId(req);

    // SEC: `select` explícito (allowlist) — NUNCA retorna password_hash nem
    // outros campos sensíveis ao frontend. Campos novos e sensíveis adicionados
    // ao modelo User no futuro ficam de fora por padrão (fail-safe).
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        tenant_id: true,
        created_at: true,
      },
    });
    if (!user) {
      return reply.code(404).send({ message: "User not found" });
    }
    return reply.send(user);
  };

  requestPin = async (
    req: FastifyRequest<{ Body: z.infer<typeof requestPinSchema> }>,
    reply: FastifyReply,
  ) => {
    const authService = new AuthService(req.server);
    const { phone, tenantId } = req.body;
    const result = await authService.requestCustomerPin(phone, tenantId);
    return reply.send(result);
  };

  verifyPin = async (
    req: FastifyRequest<{ Body: z.infer<typeof verifyPinSchema> }>,
    reply: FastifyReply,
  ) => {
    const authService = new AuthService(req.server);
    const { phone, pin, tenantId, name } = req.body;
    const result = await authService.verifyCustomerPin(phone, pin, tenantId, name);

    this.setCookies(reply, result.token, result.refreshToken);

    return reply.send({ user: result.user, token: result.token });
  };
}

export const authController = new AuthController();
