import { FastifyInstance } from "fastify";
import { AppError } from "../../../shared/errors/AppError";
import { z } from "zod";
import { loginSchema } from "../schemas/auth.schema";
import crypto from "crypto";
import { env } from "../../../config/env";
import bcrypt from "bcryptjs";
import { connectRedis } from "../../../config/redis-client";
import { whatsappService } from "../../../shared/services/whatsapp.service";
import { emailService } from "../../../shared/services/email.service";
import {
  IUserRepository,
  userRepository,
} from "../repositories/user.repository";
import {
  changePasswordSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from "../schemas/auth.schema";

// TTL (segundos) do token de reset de senha guardado no Redis.
const PASSWORD_RESET_TTL_SECONDS = 30 * 60; // 30 minutos
// Prefixo da chave que guarda o token de reset → userId.
const PWRESET_KEY_PREFIX = "pwreset:";
// Prefixo da chave que guarda um refresh token revogado (logout).
const REVOKED_KEY_PREFIX = "revoked:";
// Custo do bcrypt para hash de senha.
const BCRYPT_SALT_ROUNDS = 10;

export class AuthService {
  // app: JWT (infra). userRepo: dados (DIP). Redis/bcrypt/mensageria são orquestrados
  // pelo serviço — não são acesso a banco e ficam aqui de propósito.
  constructor(
    private app: FastifyInstance,
    private userRepo: IUserRepository = userRepository,
  ) {}

  async login(
    credentials: z.infer<typeof loginSchema>,
    userAgent: string,
    ipAddress: string,
  ) {
    const { email, password } = credentials;

    const user = await this.userRepo.findByEmail(email);

    if (!user || !user.password_hash) {
      throw new AppError("E-mail ou senha inválidos", 401);
    }

    const isPasswordValid = await bcrypt.compare(
      password as string,
      user.password_hash,
    );
    if (!isPasswordValid) {
      throw new AppError("E-mail ou senha inválidos", 401);
    }

    const [accessToken, refreshToken] = await this.generateTokenPair(user);

    return {
      token: accessToken,
      refreshToken: refreshToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        tenantId: user.tenant_id,
      },
    };
  }

  async refresh(token: string) {
    let decoded: any;
    try {
      decoded = this.app.jwt.verify(token);
      if (decoded.type !== "refresh") throw new Error();
    } catch (err) {
      throw new AppError("Sessão expirada ou inválida", 401);
    }

    // Blacklist (logout): se o nonce deste refresh foi revogado, rejeita.
    if (decoded.nonce) {
      const redis = await connectRedis().catch(() => undefined);
      if (redis) {
        const revoked = await redis.get(
          `${REVOKED_KEY_PREFIX}${decoded.nonce}`,
        );
        if (revoked) {
          throw new AppError("Sessão expirada ou inválida", 401);
        }
      }
    }

    const user = await this.userRepo.findById(decoded.id);

    if (!user) {
      throw new AppError("Sessão inválida", 401);
    }

    const [accessToken, refreshToken] = await this.generateTokenPair(user);

    return {
      token: accessToken,
      refreshToken: refreshToken,
    };
  }

  /**
   * Logout: revoga o refresh token (JWT stateless) adicionando o seu `nonce`
   * a uma blacklist no Redis, com TTL = tempo restante até a expiração do token.
   * O `refresh()` consulta essa blacklist e rejeita tokens revogados.
   * Falha silenciosa: nunca lança (logout deve ser idempotente / best-effort).
   */
  async logout(refreshToken: string | undefined) {
    if (!refreshToken) return;

    let decoded: any;
    try {
      decoded = this.app.jwt.verify(refreshToken);
    } catch {
      // Token inválido/expirado: nada a revogar.
      return;
    }

    if (decoded?.type !== "refresh" || !decoded?.nonce) return;

    // TTL = segundos restantes até o `exp` do token (não deixa a chave viva mais
    // do que o próprio token; após expirar, o JWT já é inválido por si só).
    const nowSeconds = Math.floor(Date.now() / 1000);
    const ttl = typeof decoded.exp === "number" ? decoded.exp - nowSeconds : 0;
    if (ttl <= 0) return;

    const redis = await connectRedis().catch(() => undefined);
    if (!redis) return;

    await redis
      .set(`${REVOKED_KEY_PREFIX}${decoded.nonce}`, "1", "EX", ttl)
      .catch(() => undefined);
  }

  async checkAdminExists() {
    const count = await this.userRepo.countByRole("TENANT_ADMIN");
    return { exists: count > 0 };
  }

  async register() {
    throw new AppError("Not implemented yet", 501);
  }

  /**
   * Troca a senha de um usuário autenticado. Valida a senha atual via bcrypt
   * antes de gravar o hash da nova.
   */
  async changePassword(
    userId: string,
    input: z.infer<typeof changePasswordSchema>,
  ) {
    const { currentPassword, newPassword } = input;

    const user = await this.userRepo.findById(userId);
    if (!user || !user.password_hash) {
      throw new AppError("Usuário sem senha cadastrada", 400);
    }

    const isValid = await bcrypt.compare(currentPassword, user.password_hash);
    if (!isValid) {
      throw new AppError("Senha atual incorreta", 401);
    }

    const newHash = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);
    await this.userRepo.updatePasswordHash(userId, newHash);

    return { message: "Senha atualizada com sucesso" };
  }

  /**
   * Fluxo "esqueci a senha".
   * SEGURANÇA: responde SEMPRE a mesma mensagem genérica, exista ou não o e-mail,
   * para não vazar quais e-mails estão cadastrados. Só gera token + envia e-mail
   * quando o usuário realmente existe.
   */
  async forgotPassword(input: z.infer<typeof forgotPasswordSchema>) {
    const { email } = input;
    const genericResponse = {
      message: "Se o e-mail existir, enviamos as instruções de recuperação.",
    };

    const user = await this.userRepo.findByEmail(email);

    // E-mail não cadastrado (ou usuário sem e-mail): resposta genérica, sem vazar.
    if (!user || !user.email) {
      return genericResponse;
    }

    const redis = await connectRedis().catch(() => undefined);
    if (!redis) {
      // Sem Redis não há como guardar o token com segurança. Responde genérico
      // (não vaza) mas registra para o operador investigar.
      console.error("[forgotPassword] Redis indisponível — token não gerado.");
      return genericResponse;
    }

    const token = crypto.randomBytes(32).toString("hex");
    await redis.set(
      `${PWRESET_KEY_PREFIX}${token}`,
      user.id,
      "EX",
      PASSWORD_RESET_TTL_SECONDS,
    );

    const link = `${env.FRONT_URL}/redefinir-senha?token=${token}`;

    const sent = await emailService.send({
      to: user.email,
      subject: "Recuperação de senha - Growingman",
      html: this.buildResetEmailHtml(user.name, link),
      text: `Você solicitou a redefinição da sua senha. Acesse o link para continuar (válido por 30 minutos): ${link}`,
    });

    // Em dev, sem Resend configurada, loga o link para permitir o teste manual.
    if (!sent && env.NODE_ENV !== "production") {
      console.log(
        `[forgotPassword][dev] Link de reset para ${user.email}: ${link}`,
      );
    }

    return genericResponse;
  }

  /**
   * Redefine a senha a partir de um token válido do Redis. Consome o token
   * (uso único) ao final. Token inválido/expirado → 400.
   */
  async resetPassword(input: z.infer<typeof resetPasswordSchema>) {
    const { token, newPassword } = input;

    const redis = await connectRedis().catch(() => undefined);
    if (!redis) {
      throw new AppError("Serviço de recuperação indisponível.", 503);
    }

    const key = `${PWRESET_KEY_PREFIX}${token}`;
    const userId = await redis.get(key);

    if (!userId) {
      throw new AppError("Token inválido ou expirado.", 400);
    }

    const user = await this.userRepo.findById(userId);
    if (!user) {
      // Usuário sumiu entre o pedido e o reset: invalida o token e recusa.
      await redis.del(key).catch(() => undefined);
      throw new AppError("Token inválido ou expirado.", 400);
    }

    const newHash = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);
    await this.userRepo.updatePasswordHash(user.id, newHash);

    // Token de uso único: invalida após o uso.
    await redis.del(key).catch(() => undefined);

    return { message: "Senha redefinida com sucesso." };
  }

  private buildResetEmailHtml(name: string, link: string): string {
    return `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto;">
        <h2 style="color: #111;">Recuperação de senha</h2>
        <p>Olá, ${name}.</p>
        <p>Recebemos um pedido para redefinir a sua senha. Clique no botão abaixo para continuar. O link é válido por 30 minutos.</p>
        <p style="text-align: center; margin: 32px 0;">
          <a href="${link}" style="background: #111; color: #fff; padding: 12px 24px; border-radius: 8px; text-decoration: none; display: inline-block;">Redefinir senha</a>
        </p>
        <p style="color: #666; font-size: 13px;">Se você não solicitou esta alteração, ignore este e-mail — sua senha permanece a mesma.</p>
      </div>
    `;
  }

  /** Normaliza telefone para só dígitos (chave estável no Redis). */
  private normalizePhone(phone: string): string {
    return phone.replace(/\D/g, "");
  }

  private otpKey(tenantId: string, phone: string): string {
    return `otp:${tenantId}:${this.normalizePhone(phone)}`;
  }

  /**
   * Gera um PIN de 4 dígitos, guarda no Redis (TTL 5 min) e envia via WhatsApp.
   * Se a Z-API não estiver configurada (dev), loga o PIN no console para teste.
   */
  async requestCustomerPin(phone: string, tenantId: string) {
    const redis = await connectRedis();
    if (!redis) {
      throw new AppError("Serviço de OTP indisponível (Redis).", 503);
    }

    // SEC: PIN gerado com CSPRNG (crypto.randomInt), não Math.random() —
    // Math.random não é criptograficamente seguro e seria previsível para um
    // atacante que observe PINs anteriores. randomInt(1000, 10000) → 1000..9999.
    const pin = String(crypto.randomInt(1000, 10000)); // 4 dígitos
    await redis.set(this.otpKey(tenantId, phone), pin, "EX", 5 * 60);

    const message = `Seu código de acesso é: ${pin}\nVálido por 5 minutos.`;
    // Número do SISTEMA de propósito, não o da barbearia: o PIN é o que destranca
    // o login, e uma barbearia com o WhatsApp dela desconectado não pode deixar
    // os próprios clientes sem conseguir entrar.
    const sent = await whatsappService.sendFromSystem(
      this.normalizePhone(phone),
      message,
      // Sai pelo número do sistema, mas o volume é atribuído à barbearia: é
      // cliente dela entrando na conta dela, e é por barbearia que se mede.
      { tenantId, categoria: 'UTILITY' },
    );

    if (!sent && env.NODE_ENV !== "production") {
      // Em dev sem WhatsApp configurado, facilita o teste.
      console.log(`[OTP][dev] PIN para ${phone}: ${pin}`);
    }

    return { sent, message: "PIN enviado." };
  }

  /**
   * Valida o PIN; se correto, encontra ou cria o cliente (User CLIENT) no tenant
   * e devolve um par de tokens — mesmo formato do login do admin.
   */
  async verifyCustomerPin(
    phone: string,
    pin: string,
    tenantId: string,
    name?: string,
  ) {
    const redis = await connectRedis();
    if (!redis) {
      throw new AppError("Serviço de OTP indisponível (Redis).", 503);
    }

    const key = this.otpKey(tenantId, phone);
    const stored = await redis.get(key);

    if (!stored || stored !== pin) {
      throw new AppError("Código inválido ou expirado.", 401);
    }

    await redis.del(key); // consome o PIN (uso único)

    const normalizedPhone = this.normalizePhone(phone);

    // Encontra o cliente pelo telefone no tenant, ou cria no primeiro acesso.
    let user = await this.userRepo.findClientByPhone(tenantId, normalizedPhone);

    if (!user) {
      user = await this.userRepo.createClient(
        tenantId,
        name?.trim() || "Cliente",
        normalizedPhone,
      );
    }

    const [accessToken, refreshToken] = await this.generateTokenPair(user);

    return {
      user: {
        id: user.id,
        name: user.name,
        phone: user.phone,
        role: user.role,
      },
      token: accessToken,
      refreshToken,
    };
  }

  private async generateTokenPair(user: any) {
    const payload = {
      sub: user.id,
      id: user.id,
      tenantId: user.tenant_id,
      role: user.role,
      email: user.email,
    };

    const [accessToken, refreshTokenStr] = await Promise.all([
      this.app.jwt.sign({ ...payload, type: "access" }, { expiresIn: "15m" }),
      this.app.jwt.sign(
        {
          id: payload.id,
          type: "refresh",
          nonce: crypto.randomBytes(16).toString("hex"),
        },
        { expiresIn: "7d" },
      ),
    ]);

    return [accessToken, refreshTokenStr];
  }
}
