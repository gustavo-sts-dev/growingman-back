"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AuthService = void 0;
const barber_repository_1 = require("../../barbers/repositories/barber.repository");
const barber_model_1 = require("../../barbers/models/barber.model");
const token_model_1 = require("../models/token.model");
const AppError_1 = require("../../../shared/errors/AppError");
const crypto_1 = __importDefault(require("crypto"));
class AuthService {
    constructor(app) {
        this.app = app;
    }
    async login(credentials, userAgent, ipAddress) {
        const { email, password } = credentials;
        console.log('🔍 Looking for user with email:', email);
        const barber = await barber_repository_1.barberRepository.findByEmail(email);
        if (!barber) {
            console.log('❌ User not found');
            throw new AppError_1.AppError('Invalid email or password', 401);
        }
        console.log('✅ User found:', barber.fullName);
        if (!barber.isActive) {
            console.log('❌ User is inactive');
            throw new AppError_1.AppError('User is inactive', 403);
        }
        console.log('🔑 Comparing password...');
        const isPasswordValid = await barber.comparePassword(password);
        if (!isPasswordValid) {
            console.log('❌ Invalid password');
            throw new AppError_1.AppError('Invalid email or password', 401);
        }
        console.log('✅ Password valid');
        console.log('📅 Updating last login...');
        await barber_repository_1.barberRepository.updateLastLogin(barber._id.toString());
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
    async refresh(token, userAgent, ipAddress) {
        const storedToken = await token_model_1.RefreshToken.findOne({ token });
        if (!storedToken) {
            throw new AppError_1.AppError('Invalid refresh token', 401);
        }
        let decoded;
        try {
            decoded = this.app.jwt.verify(token);
        }
        catch (err) {
            throw new AppError_1.AppError('Invalid refresh token', 401);
        }
        const barber = await barber_repository_1.barberRepository.findById(storedToken.barberId.toString());
        if (!barber || !barber.isActive) {
            throw new AppError_1.AppError('User not found or inactive', 401);
        }
        await token_model_1.RefreshToken.findByIdAndDelete(storedToken._id);
        const { accessToken, refreshToken } = await this.generateTokenPair(barber, userAgent, ipAddress);
        return {
            token: accessToken,
            refreshToken
        };
    }
    async logout(token) {
        const decoded = this.app.jwt.decode(token);
        if (decoded) {
            const expiresAt = new Date(decoded.exp * 1000);
            await token_model_1.BlacklistedToken.create({
                token,
                reason: 'logout',
                expiresAt
            });
        }
    }
    async checkAdminExists() {
        const count = await barber_repository_1.barberRepository.count({ role: 'admin' });
        return { exists: count > 0 };
    }
    async register(data, userAgent, ipAddress) {
        if (data.role === 'admin') {
            const { exists } = await this.checkAdminExists();
            if (exists) {
            }
        }
        const existing = await barber_repository_1.barberRepository.findByEmail(data.email);
        if (existing)
            throw new AppError_1.AppError('Email already in use', 409);
        const barber = await barber_repository_1.barberRepository.create({
            ...data,
            isActive: true
        });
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
    async changePassword(userId, current, newer) {
        const barberDoc = await barber_model_1.Barber.findById(userId);
        if (!barberDoc)
            throw new AppError_1.AppError('User not found', 404);
        const isValid = await barberDoc.comparePassword(current);
        if (!isValid)
            throw new AppError_1.AppError('Invalid current password', 401);
        barberDoc.password = newer;
        await barberDoc.save();
    }
    async generateTokenPair(barber, userAgent, ipAddress) {
        const accessToken = this.app.jwt.sign({
            id: barber._id.toString(),
            role: barber.role,
            email: barber.email,
            type: 'access'
        }, { expiresIn: '15m' });
        const nonce = crypto_1.default.randomBytes(16).toString('hex');
        const refreshTokenStr = this.app.jwt.sign({
            id: barber._id.toString(),
            type: 'refresh',
            nonce
        }, { expiresIn: '7d' });
        await this.saveRefreshToken(barber._id, refreshTokenStr, userAgent, ipAddress);
        return { accessToken, refreshToken: refreshTokenStr };
    }
    async saveRefreshToken(barberId, token, userAgent, ipAddress) {
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + 7);
        const count = await token_model_1.RefreshToken.countDocuments({ barberId });
        if (count >= 5) {
            const oldest = await token_model_1.RefreshToken.findOne({ barberId }).sort({ createdAt: 1 });
            if (oldest)
                await token_model_1.RefreshToken.findByIdAndDelete(oldest._id);
        }
        await token_model_1.RefreshToken.create({
            barberId,
            token,
            expiresAt,
            ipAddress,
            userAgent
        });
    }
}
exports.AuthService = AuthService;
