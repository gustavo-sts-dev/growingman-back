import mongoose, { Document, Schema } from 'mongoose';

export interface IReview extends Document {
  name: string;
  rating: number;
  comment: string;
  source: 'google_maps' | 'website' | 'facebook' | 'instagram';
  approved: boolean;
  initials: string;
  createdAt: Date;
  updatedAt: Date;
}

const reviewSchema = new Schema<IReview>({
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 100
  },
  rating: {
    type: Number,
    required: true,
    min: 1,
    max: 5
  },
  comment: {
    type: String,
    required: true,
    trim: true,
    maxlength: 500
  },
  source: {
    type: String,
    enum: ['google_maps', 'website', 'facebook', 'instagram'],
    default: 'website'
  },
  approved: {
    type: Boolean,
    default: false
  },
  initials: {
    type: String,
    required: true
  }
}, {
  timestamps: true
});

// Índices para listagem na home (Aprovados + Melhores avaliações)
reviewSchema.index({ approved: 1, rating: -1 });
// Índice para admin
reviewSchema.index({ createdAt: -1 });


export const Review = mongoose.model<IReview>('Review', reviewSchema);
