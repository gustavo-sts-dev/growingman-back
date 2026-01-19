import mongoose, { Document, Schema } from 'mongoose';

export interface IService extends Document {
  name: string;
  description?: string;
  price: number;
  duration: number; // in minutes
  category: 'corte' | 'barba' | 'combo' | 'tratamento' | 'outros';
  icon?: string;
  iconType: 'fontawesome' | 'emoji';
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const serviceSchema = new Schema<IService>({
  name: { type: String, required: true, trim: true },
  description: { type: String, trim: true },
  price: { type: Number, required: true, min: 0 },
  duration: { type: Number, required: true, min: 15 },
  category: {
    type: String,
    enum: ['corte', 'barba', 'combo', 'tratamento', 'outros'],
    default: 'outros',
  },
  icon: { type: String, trim: true },
  iconType: {
    type: String,
    enum: ['fontawesome', 'emoji'],
    default: 'emoji',
  },
  isActive: { type: Boolean, default: true },
}, {
  timestamps: true,
});

export const Service = mongoose.model<IService>('Service', serviceSchema);
