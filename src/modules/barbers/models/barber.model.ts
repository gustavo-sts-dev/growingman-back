import mongoose, { Document, Schema } from 'mongoose';
import bcrypt from 'bcryptjs';

export interface IBarber extends Document {
  fullName: string;
  email: string;
  phone: string;
  password?: string;
  role: 'admin' | 'barber';
  isActive: boolean;
  profileImage?: string;
  specialties: string[];
  commissionPercentage: number;
  workSchedule: {
    monday: { start?: string | null; end?: string | null; isWorking: boolean };
    tuesday: { start?: string | null; end?: string | null; isWorking: boolean };
    wednesday: { start?: string | null; end?: string | null; isWorking: boolean };
    thursday: { start?: string | null; end?: string | null; isWorking: boolean };
    friday: { start?: string | null; end?: string | null; isWorking: boolean };
    saturday: { start?: string | null; end?: string | null; isWorking: boolean };
    sunday: { start?: string | null; end?: string | null; isWorking: boolean };
  };
  googleCalendarId?: string;
  googleAccessToken?: string;
  googleRefreshToken?: string;
  registrationDate: Date;
  lastLogin?: Date;


  comparePassword(candidatePassword: string): Promise<boolean>;
  toSafeObject(): Partial<IBarber>;
}

const workDaySchema = new Schema({
  start: { type: String, default: null },
  end: { type: String, default: null },
  isWorking: { type: Boolean, default: true }
}, { _id: false });

const barberSchema = new Schema<IBarber>({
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
  googleCalendarId: {
    type: String,
    default: null
  },
  googleAccessToken: {
    type: String,
    default: null,
    select: false 
  },
  googleRefreshToken: {
    type: String,
    default: null,
    select: false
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

// Índices para listagem e busca
barberSchema.index({ fullName: 1 });
barberSchema.index({ isActive: 1 });
barberSchema.index({ role: 1 });


barberSchema.pre('save', async function () {
  if (this.isModified('password')) {
    this.password = await bcrypt.hash(this.password as string, 12);
  }

  if (this.isNew) {
    const count = await mongoose.model('Barber').countDocuments();
    if (count === 0) {
      this.role = 'admin';
    }
  }
});

barberSchema.methods.comparePassword = async function (candidatePassword: string): Promise<boolean> {
  return await bcrypt.compare(candidatePassword, this.password as string);
};

barberSchema.methods.toSafeObject = function (): Partial<IBarber> {
  const obj = this.toObject();
  delete obj.password;
  return obj;
};

export const Barber = mongoose.model<IBarber>('Barber', barberSchema);
