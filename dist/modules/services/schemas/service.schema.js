"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.serviceFilterSchema = exports.serviceIdparamSchema = exports.updateServiceSchema = exports.createServiceSchema = void 0;
const zod_1 = require("zod");
exports.createServiceSchema = zod_1.z.object({
    name: zod_1.z.string().min(3),
    description: zod_1.z.string().optional(),
    price: zod_1.z.number().min(0),
    duration: zod_1.z.number().min(15),
    category: zod_1.z.enum(['corte', 'barba', 'combo', 'tratamento', 'outros']).default('outros'),
    icon: zod_1.z.string().optional(),
    iconType: zod_1.z.enum(['fontawesome', 'emoji']).default('emoji'),
    isActive: zod_1.z.boolean().default(true),
});
exports.updateServiceSchema = exports.createServiceSchema.partial();
exports.serviceIdparamSchema = zod_1.z.object({
    serviceId: zod_1.z.string(), // We can add regex for ObjectId validation here if needed
});
exports.serviceFilterSchema = zod_1.z.object({
    isActive: zod_1.z.coerce.boolean().optional(), // fastify-zod coerces strings active=true to boolean automatically if configured? Wait, I need to check coerce in route.
    category: zod_1.z.string().optional(),
    name: zod_1.z.string().optional(),
});
