import mongoose, { Document, Schema } from 'mongoose';
import { getBrazilianNow } from '../../../shared/utils/timezone';

export interface IBlockedSlot extends Document {
  barberId: mongoose.Types.ObjectId;
  date: Date; // Important: for recurring blocked slots, this might be start date or ignored? Actually legacy blocked slot uses recurringDays
  startTime: string; // HH:MM
  endTime: string; // HH:MM
  reason: 'lunch' | 'break' | 'meeting' | 'personal' | 'maintenance' | 'other';
  description?: string;
  isRecurring: boolean;
  recurringDays: number[]; // 0=Sunday, 1=Monday...
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const blockedSlotSchema = new Schema<IBlockedSlot>({
  barberId: {
    type: Schema.Types.ObjectId,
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
    type: Schema.Types.ObjectId,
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

export const BlockedSlot = mongoose.model<IBlockedSlot>('BlockedSlot', blockedSlotSchema);
