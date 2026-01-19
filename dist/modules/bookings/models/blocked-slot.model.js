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
exports.BlockedSlot = void 0;
const mongoose_1 = __importStar(require("mongoose"));
const blockedSlotSchema = new mongoose_1.Schema({
    barberId: {
        type: mongoose_1.Schema.Types.ObjectId,
        ref: 'Barber',
        required: true
    },
    date: {
        type: Date,
        required: true
    },
    startTime: {
        type: String,
        required: true,
        match: [/^\d{2}:\d{2}$/, 'Invalid time format']
    },
    endTime: {
        type: String,
        required: true,
        match: [/^\d{2}:\d{2}$/, 'Invalid time format']
    },
    reason: {
        type: String,
        enum: ['lunch', 'break', 'meeting', 'personal', 'maintenance', 'other'],
        default: 'other'
    },
    description: {
        type: String,
        trim: true,
        maxlength: 200
    },
    isRecurring: {
        type: Boolean,
        default: false
    },
    recurringDays: {
        type: [Number],
        default: []
    },
    createdBy: {
        type: mongoose_1.Schema.Types.ObjectId,
        ref: 'Barber',
        required: true
    }
}, {
    timestamps: true
});
blockedSlotSchema.index({ barberId: 1, date: 1 });
blockedSlotSchema.index({ date: 1 });
// Pre-save validation: endTime > startTime
blockedSlotSchema.pre('save', async function () {
    const [startH, startM] = this.startTime.split(':').map(Number);
    const [endH, endM] = this.endTime.split(':').map(Number);
    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;
    if (endMinutes <= startMinutes) {
        throw new Error('End time must be after start time');
    }
});
exports.BlockedSlot = mongoose_1.default.model('BlockedSlot', blockedSlotSchema);
