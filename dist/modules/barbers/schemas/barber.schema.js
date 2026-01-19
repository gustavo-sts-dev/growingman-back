"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.barberFilterSchema = exports.barberIdParamSchema = exports.updateBarberSchema = exports.createBarberSchema = void 0;
const zod_1 = require("zod");
const workDaySchema = zod_1.z.object({
    start: zod_1.z.string().nullable().optional(),
    end: zod_1.z.string().nullable().optional(),
    isWorking: zod_1.z.boolean().default(true)
});
exports.createBarberSchema = zod_1.z.object({
    fullName: zod_1.z.string().min(3),
    email: zod_1.z.string().email(),
    phone: zod_1.z.string().min(10), // Simplistic validation
    password: zod_1.z.string().min(6),
    specialties: zod_1.z.array(zod_1.z.string()).optional(),
    commissionPercentage: zod_1.z.number().min(0).max(100).optional(),
    workSchedule: zod_1.z.object({
        monday: workDaySchema,
        tuesday: workDaySchema,
        wednesday: workDaySchema,
        thursday: workDaySchema,
        friday: workDaySchema,
        saturday: workDaySchema,
        sunday: workDaySchema
    }).optional()
});
exports.updateBarberSchema = exports.createBarberSchema.partial().extend({
    isActive: zod_1.z.boolean().optional(),
    role: zod_1.z.enum(['admin', 'barber']).optional()
});
exports.barberIdParamSchema = zod_1.z.object({
    barberId: zod_1.z.string()
});
exports.barberFilterSchema = zod_1.z.object({
    page: zod_1.z.coerce.number().default(1),
    limit: zod_1.z.coerce.number().default(50),
    search: zod_1.z.string().optional(),
    isActive: zod_1.z.string().transform(val => val === 'true').optional()
});
