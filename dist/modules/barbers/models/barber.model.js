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
exports.Barber = void 0;
const mongoose_1 = __importStar(require("mongoose"));
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const workDaySchema = new mongoose_1.Schema({
    start: { type: String, default: null },
    end: { type: String, default: null },
    isWorking: { type: Boolean, default: true }
}, { _id: false });
const barberSchema = new mongoose_1.Schema({
    fullName: {
        type: String,
        required: true,
        trim: true,
        minlength: 3
    },
    email: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true,
        match: [/^\S+@\S+\.\S+$/, 'Invalid email']
    },
    phone: {
        type: String,
        required: true,
        trim: true
    },
    password: {
        type: String,
        required: true,
        minlength: 6
    },
    role: {
        type: String,
        enum: ['admin', 'barber'],
        default: 'barber'
    },
    isActive: {
        type: Boolean,
        default: true
    },
    profileImage: {
        type: String,
        default: null
    },
    specialties: [{
            type: String,
            trim: true
        }],
    commissionPercentage: {
        type: Number,
        default: 0,
        min: 0,
        max: 100
    },
    workSchedule: {
        monday: { type: workDaySchema, default: { start: '09:00', end: '18:00', isWorking: true } },
        tuesday: { type: workDaySchema, default: { start: '09:00', end: '18:00', isWorking: true } },
        wednesday: { type: workDaySchema, default: { start: '09:00', end: '18:00', isWorking: true } },
        thursday: { type: workDaySchema, default: { start: '09:00', end: '18:00', isWorking: true } },
        friday: { type: workDaySchema, default: { start: '09:00', end: '18:00', isWorking: true } },
        saturday: { type: workDaySchema, default: { start: '09:00', end: '18:00', isWorking: true } },
        sunday: { type: workDaySchema, default: { start: null, end: null, isWorking: false } }
    },
    registrationDate: {
        type: Date,
        default: Date.now
    },
    lastLogin: {
        type: Date,
        default: null
    }
}, {
    timestamps: true
});
// Middleware for password hashing and setting first user as admin
barberSchema.pre('save', async function () {
    if (this.isModified('password')) {
        this.password = await bcryptjs_1.default.hash(this.password, 12);
    }
    if (this.isNew) {
        const count = await mongoose_1.default.model('Barber').countDocuments();
        if (count === 0) {
            this.role = 'admin';
        }
    }
});
barberSchema.methods.comparePassword = async function (candidatePassword) {
    return await bcryptjs_1.default.compare(candidatePassword, this.password);
};
barberSchema.methods.toSafeObject = function () {
    const obj = this.toObject();
    delete obj.password;
    return obj;
};
exports.Barber = mongoose_1.default.model('Barber', barberSchema);
