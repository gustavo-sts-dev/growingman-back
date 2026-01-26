import mongoose, { Document, Schema } from 'mongoose';
import { getBrazilianNow } from '../../../shared/utils/timezone';

export interface IBooking extends Document {
  customerName: string;
  customerPhone: string;
  barberId: mongoose.Types.ObjectId;
  serviceId: mongoose.Types.ObjectId;
  date: Date;
  time: string;
  status: 'pending' | 'confirmed' | 'completed' | 'cancelled' | 'no-show';
  totalPrice: number;
  notes?: string;
  paymentStatus: 'pending' | 'paid' | 'partial' | 'refunded';
  paymentMethod?: 'cash' | 'debit_card' | 'credit_card' | 'pix' | 'transfer' | 'other';
  paidAt?: Date;
  paidBy?: mongoose.Types.ObjectId;
  reminderSent: boolean;
  googleCalendarEventId?: string;
  cancelledAt?: Date;
  cancelledBy?: 'customer' | 'barber' | 'admin';
  cancellationReason?: string;
  expiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const bookingSchema = new Schema<IBooking>({
  customerName: { type: String, required: true, trim: true, minlength: 3 },
  customerPhone: { type: String, required: true, trim: true },
  barberId: { type: Schema.Types.ObjectId, ref: 'Barber', required: true },
  serviceId: { type: Schema.Types.ObjectId, ref: 'Service', required: true },
  date: {
    type: Date,
    required: true,
    validate: {
      validator: function (v: Date) {
        const today = getBrazilianNow();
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
  paidBy: { type: Schema.Types.ObjectId, ref: 'Barber' },
  reminderSent: { type: Boolean, default: false },
  googleCalendarEventId: { type: String },
  cancelledAt: { type: Date },
  cancelledBy: { type: String, enum: ['customer', 'barber', 'admin'] },
  cancellationReason: { type: String, trim: true },
  expiresAt: { type: Date }
}, {
  timestamps: true
});

// No modelo Booking
bookingSchema.index({ barberId: 1, date: 1, status: 1 });
bookingSchema.index({ date: 1, status: 1 });
bookingSchema.index({ barberId: 1, status: 1 });
bookingSchema.index({ customerPhone: 1 });
bookingSchema.index({ customerName: 'text', customerPhone: 'text' });

bookingSchema.index({ barberId: 1, date: 1, time: 1 }, { unique: true });
bookingSchema.index({ customerName: 1 });
bookingSchema.index({ date: 1 });
bookingSchema.index({ status: 1 });
bookingSchema.index({ barberId: 1, status: 1, paymentStatus: 1, date: 1 });
bookingSchema.index({ date: 1, status: 1, barberId: 1, totalPrice: 1, time: 1 });
bookingSchema.index({ barberId: 1, date: 1, status: 1, totalPrice: 1, time: 1 });
bookingSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

bookingSchema.pre('save', async function () {
  if (this.date) {
    const expirationDate = new Date(this.date);
    expirationDate.setMonth(11);
    expirationDate.setDate(31);
    expirationDate.setHours(23, 59, 59, 999);
    this.expiresAt = expirationDate;
  }
});

export const Booking = mongoose.model<IBooking>('Booking', bookingSchema);
