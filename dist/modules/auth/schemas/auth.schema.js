"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.checkAdminExistsResponseSchema = exports.changePasswordSchema = exports.registerSchema = exports.refreshResponseSchema = exports.loginResponseSchema = exports.refreshTokenSchema = exports.loginSchema = void 0;
const zod_1 = require("zod");
exports.loginSchema = zod_1.z.object({
    email: zod_1.z.string().email(),
    password: zod_1.z.string().min(1),
});
exports.refreshTokenSchema = zod_1.z.object({
    refreshToken: zod_1.z.string().min(1)
});
exports.loginResponseSchema = zod_1.z.object({
    user: zod_1.z.object({
        id: zod_1.z.string(),
        name: zod_1.z.string(),
        email: zod_1.z.string(),
        role: zod_1.z.enum(['admin', 'barber']),
    }),
});
exports.refreshResponseSchema = zod_1.z.object({
    message: zod_1.z.string()
});
exports.registerSchema = zod_1.z.object({
    fullName: zod_1.z.string().min(3),
    email: zod_1.z.string().email(),
    phone: zod_1.z.string().min(10),
    password: zod_1.z.string().min(6),
    specialties: zod_1.z.array(zod_1.z.string()).optional(),
    commissionPercentage: zod_1.z.number().min(0).max(100).optional(),
    role: zod_1.z.enum(['admin', 'barber']).optional() // Typically, role is not set by user during self-registration, only by admin. But let's allow it in schema for now and protect in service.
});
exports.changePasswordSchema = zod_1.z.object({
    currentPassword: zod_1.z.string(),
    newPassword: zod_1.z.string().min(6)
});
exports.checkAdminExistsResponseSchema = zod_1.z.object({
    exists: zod_1.z.boolean()
});
