"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.blockedSlotIdParamSchema = exports.blockedSlotFilterSchema = exports.createBlockedSlotSchema = void 0;
const zod_1 = require("zod");
exports.createBlockedSlotSchema = zod_1.z.object({
    barberId: zod_1.z.string(),
    date: zod_1.z.string().datetime(), // ISO string
    startTime: zod_1.z.string().regex(/^\d{2}:\d{2}$/, 'Invalid time HH:MM'),
    endTime: zod_1.z.string().regex(/^\d{2}:\d{2}$/, 'Invalid time HH:MM'),
    reason: zod_1.z.enum(['lunch', 'break', 'meeting', 'personal', 'maintenance', 'other']),
    description: zod_1.z.string().max(200).optional(),
    isRecurring: zod_1.z.boolean().optional(),
    recurringDays: zod_1.z.array(zod_1.z.number().min(0).max(6)).optional()
});
exports.blockedSlotFilterSchema = zod_1.z.object({
    barberId: zod_1.z.string().optional(),
    date: zod_1.z.string().datetime().optional()
});
exports.blockedSlotIdParamSchema = zod_1.z.object({
    id: zod_1.z.string()
});
