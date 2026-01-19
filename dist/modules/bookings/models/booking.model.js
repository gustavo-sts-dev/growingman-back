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
Object.defineProperty(exports, "__esModule", { value: true });
exports.Booking = void 0;
const mongoose_1 = __importStar(require("mongoose"));
const timezone_1 = require("../../../shared/utils/timezone");
const bookingSchema = new mongoose_1.Schema({
    customerName: { type: String, required: true, trim: true, minlength: 3 },
    customerPhone: { type: String, required: true, trim: true },
    barberId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Barber', required: true },
    serviceId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Service', required: true },
    date: {
        type: Date,
        required: true,
        validate: {
            validator: function (v) {
                const today = (0, timezone_1.getBrazilianNow)();
                today.setHours(0, 0, 0, 0);
                return v >= today;
            },
            message: 'Cannot book past dates'
        }
    },
    time: { type: String, required: true, match: [/^\d{2}:\d{2}$/, 'Invalid time format'] },
    status: {
        type: String,
        enum: ['pending', 'confirmed', 'completed', 'cancelled', 'no-show'],
        default: 'pending'
    },
    totalPrice: { type: Number, required: true, min: 0 },
    notes: { type: String, trim: true, maxlength: 500 },
    paymentStatus: {
        type: String,
        enum: ['pending', 'paid', 'partial', 'refunded'],
        default: 'pending'
    },
    paymentMethod: {
        type: String,
        enum: ['cash', 'debit_card', 'credit_card', 'pix', 'transfer', 'other']
    },
    paidAt: { type: Date },
    paidBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Barber' },
    reminderSent: { type: Boolean, default: false },
    cancelledAt: { type: Date },
    cancelledBy: { type: String, enum: ['customer', 'barber', 'admin'] },
    cancellationReason: { type: String, trim: true },
    expiresAt: { type: Date }
}, {
    timestamps: true
});
bookingSchema.index({ barberId: 1, date: 1, time: 1 }, { unique: true }); // Prevent double booking same time/barber
bookingSchema.index({ customerPhone: 1 });
bookingSchema.index({ date: 1, status: 1 });
bookingSchema.index({ barberId: 1, status: 1 });
bookingSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
// Pre-save to set expiresAt
bookingSchema.pre('save', async function () {
    if (this.date) {
        const expirationDate = new Date(this.date);
        expirationDate.setMonth(11); // December
        expirationDate.setDate(31);
        expirationDate.setHours(23, 59, 59, 999);
        this.expiresAt = expirationDate;
    }
});
exports.Booking = mongoose_1.default.model('Booking', bookingSchema);
