"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.bookingRoutes = bookingRoutes;
const booking_controller_1 = require("./controllers/booking.controller");
const booking_schema_1 = require("./schemas/booking.schema");
const zod_1 = __importDefault(require("zod"));
async function bookingRoutes(app) {
    // Public Routes (Booking Page)
    app.withTypeProvider().post('/', {
        config: {
            rateLimit: {
                max: 10,
                timeWindow: '1 hour'
            }
        },
        schema: {
            tags: ['Bookings'],
            summary: 'Create a new booking',
            body: booking_schema_1.createBookingSchema
        }
    }, booking_controller_1.bookingController.create);
    app.withTypeProvider().get('/availability', {
        schema: {
            tags: ['Bookings'],
            summary: 'Check availability for a barber on a date',
            querystring: zod_1.default.object({
                barberId: zod_1.default.string(),
                date: zod_1.default.string()
            })
        }
    }, booking_controller_1.bookingController.checkAvailability);
    // Authenticated Routes (Admin/Barber Panel)
    app.withTypeProvider().get('/', {
        onRequest: [app.authenticate],
        schema: {
            tags: ['Bookings'],
            summary: 'List bookings',
            querystring: booking_schema_1.bookingFilterSchema,
            security: [{ bearerAuth: [] }]
        }
    }, booking_controller_1.bookingController.list);
    app.withTypeProvider().get('/customers', {
        onRequest: [app.authenticate],
        schema: {
            tags: ['Bookings', 'Customers'],
            summary: 'List customers',
            querystring: zod_1.default.object({
                page: zod_1.default.coerce.number().optional().default(1),
                limit: zod_1.default.coerce.number().optional().default(20),
                search: zod_1.default.string().optional()
            }),
            security: [{ bearerAuth: [] }]
        }
    }, booking_controller_1.bookingController.getCustomers);
    app.withTypeProvider().get('/:bookingId', {
        onRequest: [app.authenticate],
        schema: {
            tags: ['Bookings'],
            summary: 'Get booking by ID',
            params: booking_schema_1.bookingIdParamSchema,
            security: [{ bearerAuth: [] }]
        }
    }, booking_controller_1.bookingController.getById);
    app.withTypeProvider().patch('/:bookingId/status', {
        onRequest: [app.authenticate],
        schema: {
            tags: ['Bookings'],
            summary: 'Update booking status',
            params: booking_schema_1.bookingIdParamSchema,
            body: booking_schema_1.updateBookingStatusSchema,
            security: [{ bearerAuth: [] }]
        }
    }, booking_controller_1.bookingController.updateStatus);
    app.withTypeProvider().patch('/:bookingId/cancel', {
        onRequest: [app.authenticate],
        schema: {
            tags: ['Bookings'],
            summary: 'Cancel booking',
            params: booking_schema_1.bookingIdParamSchema,
            body: {
                type: 'object',
                properties: {
                    cancellationReason: { type: 'string' }
                }
            },
            security: [{ bearerAuth: [] }]
        }
    }, booking_controller_1.bookingController.cancel);
    // Blocked Slots Routes
    app.withTypeProvider().post('/blocked-slots', {
        onRequest: [app.authenticate],
        schema: {
            tags: ['Bookings'],
            summary: 'Block a time slot',
            security: [{ bearerAuth: [] }]
        }
    }, async (req, reply) => {
        const { blockedSlotController } = await Promise.resolve().then(() => __importStar(require('./controllers/blocked-slot.controller')));
        return blockedSlotController.create(req, reply);
    });
    app.withTypeProvider().get('/blocked-slots', {
        onRequest: [app.authenticate],
        schema: {
            tags: ['Bookings'],
            summary: 'List blocked slots',
            security: [{ bearerAuth: [] }]
        }
    }, async (req, reply) => {
        const { blockedSlotController } = await Promise.resolve().then(() => __importStar(require('./controllers/blocked-slot.controller')));
        return blockedSlotController.list(req, reply);
    });
    app.withTypeProvider().delete('/blocked-slots/:id', {
        onRequest: [app.authenticate],
        schema: {
            tags: ['Bookings'],
            summary: 'Delete a blocked slot',
            security: [{ bearerAuth: [] }]
        }
    }, async (req, reply) => {
        const { blockedSlotController } = await Promise.resolve().then(() => __importStar(require('./controllers/blocked-slot.controller')));
        return blockedSlotController.delete(req, reply);
    });
}
