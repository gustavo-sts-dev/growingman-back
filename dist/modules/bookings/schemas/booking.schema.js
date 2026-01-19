"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.bookingIdParamSchema = exports.bookingFilterSchema = exports.updateBookingStatusSchema = exports.createBookingSchema = void 0;
const zod_1 = require("zod");
exports.createBookingSchema = zod_1.z.object({
    customerName: zod_1.z.string().min(3),
    customerPhone: zod_1.z.string().min(10), // You might want strict regex
    barberId: zod_1.z.string(), // ObjectId
    serviceId: zod_1.z.string(), // ObjectId
    date: zod_1.z.string(), // YYYY-MM-DD or ISO accepted
    time: zod_1.z.string().regex(/^\d{2}:\d{2}$/, 'Invalid time HH:MM'),
    notes: zod_1.z.string().max(500).optional(),
});
exports.updateBookingStatusSchema = zod_1.z.object({
    status: zod_1.z.enum(['pending', 'confirmed', 'completed', 'cancelled', 'no-show']),
    cancellationReason: zod_1.z.string().optional() // Only relevant if status is cancelled
});
exports.bookingFilterSchema = zod_1.z.object({
    page: zod_1.z.coerce.number().default(1),
    limit: zod_1.z.coerce.number().default(20),
    barberId: zod_1.z.string().optional(),
    status: zod_1.z.enum(['pending', 'confirmed', 'completed', 'cancelled', 'no-show']).optional(),
    date: zod_1.z.string().optional(), // YYYY-MM-DD
    search: zod_1.z.string().optional(),
    createdAtStart: zod_1.z.string().optional()
});
exports.bookingIdParamSchema = zod_1.z.object({
    bookingId: zod_1.z.string()
});
