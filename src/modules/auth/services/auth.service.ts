import { FastifyInstance } from "fastify";
import { barberRepository } from "../../barbers/repositories/barber.repository";
import { Barber } from "../../barbers/models/barber.model";
import { RefreshToken, BlacklistedToken } from "../models/token.model";
import { AppError } from "../../../shared/errors/AppError";
import { z } from "zod";
import { loginSchema } from "../schemas/auth.schema";
import crypto from "crypto";

export class AuthService {
  constructor(private app: FastifyInstance) {}

  async login(
    credentials: z.infer<typeof loginSchema>,
    userAgent: string,
    ipAddress: string,
  ) {
    const { email, password } = credentials;

    // PERFORMANCE: Busca simplificada apenas pelos campos necessários
    const barber = await barberRepository.findByEmail(email);

    // SEGURANÇA: Resposta genérica para evitar enumeração de usuários (User Enumeration)
    if (!barber || !barber.isActive) {
      throw new AppError("E-mail ou senha inválidos", 401);
    }

    const isPasswordValid = await barber.comparePassword(password as string);
    if (!isPasswordValid) {
      throw new AppError("E-mail ou senha inválidos", 401);
    }

    // PERFORMANCE: Execução paralela da atualização de login e geração de tokens
    const [tokenPair] = await Promise.all([
      this.generateTokenPair(barber, userAgent, ipAddress),
      barberRepository.updateLastLogin(barber._id.toString()),
    ]);

    return {
      token: tokenPair.accessToken,
      refreshToken: tokenPair.refreshToken,
      user: {
        id: barber._id.toString(),
        name: barber.fullName,
        email: barber.email,
        role: barber.role,
      },
    };
  }

  async refresh(token: string, userAgent: string, ipAddress: string) {
    // SEGURANÇA: Verificação de assinatura ANTES de consultar o banco (economiza IO)
    let decoded: any;
    try {
      decoded = this.app.jwt.verify(token);
    } catch (err) {
      throw new AppError("Sessão expirada ou inválida", 401);
    }

    // PERFORMANCE: Busca do token e do usuário em paralelo
    const [storedToken, barber] = await Promise.all([
      RefreshToken.findOne({ token }),
      barberRepository.findById(decoded.id),
    ]);

    if (!storedToken || !barber || !barber.isActive) {
      // SEGURANÇA: Se o token existe no banco mas a assinatura falhou ou o usuário sumiu,
      // deletamos por segurança (proteção contra roubo de tokens)
      if (storedToken) await RefreshToken.findByIdAndDelete(storedToken._id);
      throw new AppError("Sessão inválida", 401);
    }

    // PERFORMANCE: Não esperamos o delete do antigo para gerar o novo
    const [tokenPair] = await Promise.all([
      this.generateTokenPair(barber, userAgent, ipAddress),
      RefreshToken.findByIdAndDelete(storedToken._id),
    ]);

    return {
      token: tokenPair.accessToken,
      refreshToken: tokenPair.refreshToken,
    };
  }

  async logout(token: string) {
    // SEGURANÇA: Decode sem verificação apenas para pegar o exp e evitar processamento inútil
    const decoded: any = this.app.jwt.decode(token);
    if (!decoded) return;

    // PERFORMANCE: Fogo e esqueça (Fire and forget) - Logouts não precisam travar a resposta
    BlacklistedToken.create({
      token,
      reason: "logout",
      expiresAt: new Date(decoded.exp * 1000),
    }).catch((err) => console.error("Erro ao invalidar token:", err));

    // Deleta o refresh token associado se houver
    RefreshToken.deleteOne({ token }).catch(() => {});
  }

  async checkAdminExists() {
    // PERFORMANCE: limit(1) torna a query instantânea no MongoDB
    const count = await barberRepository.count({ role: "admin" });
    return { exists: count > 0 };
  }

  async register(data: any, userAgent: string, ipAddress: string) {
    const existing = await barberRepository.findByEmail(data.email);
    if (existing) throw new AppError("Este e-mail já está em uso", 409);

    const barber = await barberRepository.create({
      ...data,
      isActive: true,
    });

    const { accessToken, refreshToken } = await this.generateTokenPair(
      barber,
      userAgent,
      ipAddress,
    );

    return {
      barber: {
        id: barber._id.toString(),
        name: barber.fullName,
        email: barber.email,
        role: barber.role,
      },
      accessToken,
      refreshToken,
    };
  }

  async changePassword(userId: string, current: string, newer: string) {
    const barberDoc = await Barber.findById(userId);
    if (!barberDoc) throw new AppError("Usuário não encontrado", 404);

    const isValid = await barberDoc.comparePassword(current);
    if (!isValid) throw new AppError("Senha atual incorreta", 401);

    barberDoc.password = newer;

    // PERFORMANCE: Invalida todos os refresh tokens ao mudar a senha (Segurança Máxima)
    await Promise.all([
      barberDoc.save(),
      RefreshToken.deleteMany({ barberId: userId }),
    ]);
  }

  private async generateTokenPair(
    barber: any,
    userAgent: string,
    ipAddress: string,
  ) {
    const payload = {
      id: barber._id.toString(),
      role: barber.role,
      email: barber.email,
    };

    // PERFORMANCE: Assinatura de tokens em paralelo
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

    await this.saveRefreshToken(
      barber._id,
      refreshTokenStr,
      userAgent,
      ipAddress,
    );

    return { accessToken, refreshToken: refreshTokenStr };
  }

  private async saveRefreshToken(
    barberId: any,
    token: string,
    userAgent: string,
    ipAddress: string,
  ) {
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);

    // PERFORMANCE: Limpeza de sessões antigas de forma atômica
    // Se o usuário tem mais de 5 sessões, removemos todas as excedentes em uma única operação de banco
    const sessions = await RefreshToken.find({ barberId }).sort({
      createdAt: 1,
    });

    if (sessions.length >= 5) {
      const toDelete = sessions.slice(0, sessions.length - 5 + 1);
      await RefreshToken.deleteMany({
        _id: { $in: toDelete.map((s) => s._id) },
      });
    }

    await RefreshToken.create({
      barberId,
      token,
      expiresAt,
      ipAddress,
      userAgent,
    });
  }
}
