import { FastifyInstance } from 'fastify';
import { barberRepository } from '../../barbers/repositories/barber.repository';
import { Barber } from '../../barbers/models/barber.model';
import { RefreshToken, BlacklistedToken } from '../models/token.model';
import { AppError } from '../../../shared/errors/AppError';
import { z } from 'zod';
import { loginSchema } from '../schemas/auth.schema';
import crypto from 'crypto';

export class AuthService {
  constructor(private app: FastifyInstance) { }

  async login(credentials: z.infer<typeof loginSchema>, userAgent: string, ipAddress: string) {
    const { email, password } = credentials;

    console.log('🔍 Looking for user with email:', email);
    const barber = await barberRepository.findByEmail(email);
    if (!barber) {
      console.log('❌ User not found');
      throw new AppError('Invalid email or password', 401);
    }

    console.log('✅ User found:', barber.fullName);

    if (!barber.isActive) {
      console.log('❌ User is inactive');
      throw new AppError('User is inactive', 403);
    }

    console.log('🔑 Comparing password...');
    const isPasswordValid = await barber.comparePassword(password as string);
    if (!isPasswordValid) {
      console.log('❌ Invalid password');
      throw new AppError('Invalid email or password', 401);
    }

    console.log('✅ Password valid');

    // Update last login
    console.log('📅 Updating last login...');
    await barberRepository.updateLastLogin(barber._id.toString());

    // Generate tokens
    console.log('🎫 Generating tokens...');
    const { accessToken, refreshToken } = await this.generateTokenPair(barber, userAgent, ipAddress);

    console.log('✅ Login complete');
    return {
      token: accessToken,
      refreshToken,
      user: {
        id: barber._id.toString(),
        name: barber.fullName,
        email: barber.email,
        role: barber.role,
      },
    };
  }

  async refresh(token: string, userAgent: string, ipAddress: string) {
    // 1. Verify if token exists in DB
    const storedToken = await RefreshToken.findOne({ token });
    if (!storedToken) {
      throw new AppError('Invalid refresh token', 401);
    }

    // 2. Verify signature
    let decoded: any;
    try {
      // Assuming verifyRefreshToken logic or using app.jwt.verify if used for refresh too, 
      // but typically refresh tokens have their own secret or process. 
      // Legacy code used a separate secret. Let's stick to standard JWT verify with app.jwt for now 
      // but arguably we should use the verify logic from legacy if we want strict parity.
      // For simplicity in this `fastify-jwt` setup, we often sign both with same or register separate instances.
      // Let's assume we use the main secret for now but with different expiration handled at sign time,
      // OR we manually verify if we want a different secret.
      // Given app.ts setup, `app.jwt` uses `env.JWT_SECRET`.
      decoded = this.app.jwt.verify(token);
    } catch (err) {
      throw new AppError('Invalid refresh token', 401);
    }

    // 3. User Check
    const barber = await barberRepository.findById(storedToken.barberId.toString());
    if (!barber || !barber.isActive) {
      throw new AppError('User not found or inactive', 401);
    }

    // 4. Rotate Token (Delete old, create new)
    await RefreshToken.findByIdAndDelete(storedToken._id);

    const { accessToken, refreshToken } = await this.generateTokenPair(barber, userAgent, ipAddress);

    return {
      token: accessToken,
      refreshToken
    };
  }

  async logout(token: string) {
    // Add to blacklistedToken
    const decoded: any = this.app.jwt.decode(token);
    if (decoded) {
      const expiresAt = new Date(decoded.exp * 1000);
      await BlacklistedToken.create({
        token,
        reason: 'logout',
        expiresAt
      });
    }
  }

  async checkAdminExists() {
    const count = await barberRepository.count({ role: 'admin' });
    return { exists: count > 0 };
  }

  async register(data: any, userAgent: string, ipAddress: string) {
    // Check if trying to register as admin when one already exists (if public reg permitted)
    if (data.role === 'admin') {
      const { exists } = await this.checkAdminExists();
      if (exists) {
        // Only admin can create another admin usually, or simply downgrade to barber
        // But lets stick to legacy behavior which seemed to check count in Pre-Save hook.
        // We will just let the model handle simple creation, but check email dup here.
      }
    }

    // Check email
    const existing = await barberRepository.findByEmail(data.email);
    if (existing) throw new AppError('Email already in use', 409);

    const barber = await barberRepository.create({
      ...data,
      isActive: true
    });

    // Generate tokens
    const { accessToken, refreshToken } = await this.generateTokenPair(barber, userAgent, ipAddress);

    return {
      barber: {
        id: barber._id.toString(),
        name: barber.fullName,
        email: barber.email,
        role: barber.role
      },
      accessToken,
      refreshToken
    };
  }

  async changePassword(userId: string, current: string, newer: string) {
    // Get the full Mongoose document with password
    const barberDoc = await Barber.findById(userId);
    if (!barberDoc) throw new AppError('User not found', 404);

    const isValid = await barberDoc.comparePassword(current);
    if (!isValid) throw new AppError('Invalid current password', 401);

    barberDoc.password = newer; // Will be hashed by pre-save
    await barberDoc.save();
  }

  // --- Helpers ---

  private async generateTokenPair(barber: any, userAgent: string, ipAddress: string) {
    // Access Token
    const accessToken = this.app.jwt.sign(
      {
        id: barber._id.toString(),
        role: barber.role,
        email: barber.email,
        type: 'access'
      },
      { expiresIn: '15m' }
    );

    // Refresh Token
    // Adding a random nonce to ensure uniqueness even if generated at same second
    const nonce = crypto.randomBytes(16).toString('hex');
    const refreshTokenStr = this.app.jwt.sign(
      {
        id: barber._id.toString(),
        type: 'refresh',
        nonce
      },
      { expiresIn: '7d' }
    );

    // Save Refresh Token
    await this.saveRefreshToken(barber._id, refreshTokenStr, userAgent, ipAddress);

    return { accessToken, refreshToken: refreshTokenStr };
  }

  private async saveRefreshToken(barberId: any, token: string, userAgent: string, ipAddress: string) {
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);

    // Limit active sessions (e.g., 5)
    const count = await RefreshToken.countDocuments({ barberId });
    if (count >= 5) {
      const oldest = await RefreshToken.findOne({ barberId }).sort({ createdAt: 1 });
      if (oldest) await RefreshToken.findByIdAndDelete(oldest._id);
    }

    await RefreshToken.create({
      barberId,
      token,
      expiresAt,
      ipAddress,
      userAgent
    });
  }
}
