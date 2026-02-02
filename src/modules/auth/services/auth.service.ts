import { FastifyInstance } from "fastify";
import { barberRepository } from "../../barbers/repositories/barber.repository";
import { Barber } from "../../barbers/models/barber.model";
import { RefreshToken, BlacklistedToken } from "../models/token.model";
import { AppError } from "../../../shared/errors/AppError";
import { z } from "zod";
import { loginSchema } from "../schemas/auth.schema";
import crypto from "crypto";

export class AuthService {
  constructor(private app: FastifyInstance) { }

  async login(
    credentials: z.infer<typeof loginSchema>,
    userAgent: string,
    ipAddress: string,
  ) {
    const { email, password } = credentials;

    const barber = await barberRepository.findByEmail(email);

    if (!barber || !barber.isActive) {
      throw new AppError("E-mail ou senha inválidos", 401);
    }

    const isPasswordValid = await barber.comparePassword(password as string);
    if (!isPasswordValid) {
      throw new AppError("E-mail ou senha inválidos", 401);
    }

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
    let decoded: any;
    try {
      decoded = this.app.jwt.verify(token);
    } catch (err) {
      throw new AppError("Sessão expirada ou inválida", 401);
    }

    const [storedToken, barber] = await Promise.all([
      RefreshToken.findOne({ token }),
      barberRepository.findById(decoded.id),
    ]);

    if (!storedToken || !barber || !barber.isActive) {
      if (storedToken) await RefreshToken.findByIdAndDelete(storedToken._id);
      throw new AppError("Sessão inválida", 401);
    }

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
    const decoded: any = this.app.jwt.decode(token);
    if (!decoded) return;

    BlacklistedToken.create({
      token,
      reason: "logout",
      expiresAt: new Date(decoded.exp * 1000),
    }).catch(() => { });

    RefreshToken.deleteOne({ token }).catch(() => { });
  }

  async checkAdminExists() {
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

    await RefreshToken.create({
      barberId,
      token,
      expiresAt,
      ipAddress,
      userAgent,
    });

    RefreshToken.find({ barberId })
      .sort({ createdAt: -1 })
      .skip(5)
      .then((oldSessions) => {
        if (oldSessions.length > 0) {
          const ids = oldSessions.map((s) => s._id);
          return RefreshToken.deleteMany({ _id: { $in: ids } });
        }
      })
      .catch(() => { });
  }
}
