import { reviewRepository } from '../repositories/review.repository';
import { AppError } from '../../../shared/errors/AppError';
import { IReview } from '../models/review.model';

export class ReviewService {

  private generateInitials(name: string): string {
    return name.trim()
      .split(' ')
      .map(word => word.charAt(0).toUpperCase())
      .slice(0, 2)
      .join('');
  }

  private formatDateForDisplay(date: Date): string {
    const now = new Date();
    const diffTime = Math.abs(now.getTime() - date.getTime());
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays === 1) return 'Hoje';
    if (diffDays === 2) return 'Ontem';
    if (diffDays <= 7) return `${diffDays} dias atrás`;
    if (diffDays <= 30) return `${Math.ceil(diffDays / 7)} semanas atrás`;
    if (diffDays <= 365) return `${Math.ceil(diffDays / 30)} meses atrás`;

    return `${Math.ceil(diffDays / 365)} anos atrás`;
  }

  private formatReview(review: IReview) {
    return {
      id: review._id.toString(),
      name: review.name,
      rating: review.rating,
      comment: review.comment,
      initials: review.initials,
      source: review.source,
      approved: review.approved,
      displayDate: this.formatDateForDisplay(review.createdAt),
      createdAt: review.createdAt
    };
  }

  async getPublicReviews() {
    const reviews = await reviewRepository.findAll(true);
    const stats = await reviewRepository.getStatistics();

    return {
      reviews: reviews.map(r => this.formatReview(r)),
      statistics: {
        averageRating: parseFloat(stats.averageRating.toFixed(1)),
        totalReviews: stats.totalReviews,
        lastUpdated: new Date().toISOString()
      }
    };
  }

  async getAllReviews() {
    const reviews = await reviewRepository.findAll(false);
    const stats = await reviewRepository.getStatistics();

    return {
      reviews: reviews.map(r => this.formatReview(r)),
      statistics: {
        averageRating: parseFloat(stats.averageRating.toFixed(1)),
        totalReviews: stats.totalReviews,
        lastUpdated: new Date().toISOString(),
        approvedReviews: stats.approvedCount,
        pendingReviews: stats.totalReviews - stats.approvedCount
      }
    };
  }

  async addReview(data: Partial<IReview>, isAuthenticated = false) {
    const existing = await reviewRepository.findByName(data.name!);
    if (existing) throw new AppError('REVIEW_ALREADY_EXISTS', 409);

    const initials = this.generateInitials(data.name!);
    const approved = isAuthenticated ? (data.approved !== undefined ? data.approved : true) : false;

    const review = await reviewRepository.create({
      ...data,
      initials,
      approved
    });

    return this.formatReview(review);
  }

  async updateReview(id: string, data: Partial<IReview>) {
    const review = await reviewRepository.findById(id);
    if (!review) throw new AppError('REVIEW_NOT_FOUND', 404);

    if (data.name) {
      data.initials = this.generateInitials(data.name);
    }

    const updated = await reviewRepository.update(id, data);
    return this.formatReview(updated!);
  }

  async deleteReview(id: string) {
    const review = await reviewRepository.delete(id);
    if (!review) throw new AppError('REVIEW_NOT_FOUND', 404);
  }

  async toggleApproval(id: string, approved: boolean) {
    const review = await reviewRepository.findById(id);
    if (!review) throw new AppError('REVIEW_NOT_FOUND', 404);

    const updated = await reviewRepository.update(id, { approved });
    return this.formatReview(updated!);
  }
}

export const reviewService = new ReviewService();
