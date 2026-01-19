"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.reviewService = exports.ReviewService = void 0;
const review_repository_1 = require("../repositories/review.repository");
const AppError_1 = require("../../../shared/errors/AppError");
class ReviewService {
    generateInitials(name) {
        return name.trim()
            .split(' ')
            .map(word => word.charAt(0).toUpperCase())
            .slice(0, 2)
            .join('');
    }
    formatDateForDisplay(date) {
        const now = new Date();
        const diffTime = Math.abs(now.getTime() - date.getTime());
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        if (diffDays === 1)
            return 'Hoje';
        if (diffDays === 2)
            return 'Ontem';
        if (diffDays <= 7)
            return `${diffDays} dias atrás`;
        if (diffDays <= 30)
            return `${Math.ceil(diffDays / 7)} semanas atrás`;
        if (diffDays <= 365)
            return `${Math.ceil(diffDays / 30)} meses atrás`;
        return `${Math.ceil(diffDays / 365)} anos atrás`;
    }
    formatReview(review) {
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
        const reviews = await review_repository_1.reviewRepository.findAll(true);
        const stats = await review_repository_1.reviewRepository.getStatistics();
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
        const reviews = await review_repository_1.reviewRepository.findAll(false);
        const stats = await review_repository_1.reviewRepository.getStatistics();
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
    async addReview(data, isAuthenticated = false) {
        const existing = await review_repository_1.reviewRepository.findByName(data.name);
        if (existing)
            throw new AppError_1.AppError('REVIEW_ALREADY_EXISTS', 409);
        const initials = this.generateInitials(data.name);
        const approved = isAuthenticated ? (data.approved !== undefined ? data.approved : true) : false;
        const review = await review_repository_1.reviewRepository.create({
            ...data,
            initials,
            approved
        });
        return this.formatReview(review);
    }
    async updateReview(id, data) {
        const review = await review_repository_1.reviewRepository.findById(id);
        if (!review)
            throw new AppError_1.AppError('REVIEW_NOT_FOUND', 404);
        if (data.name) {
            data.initials = this.generateInitials(data.name);
        }
        const updated = await review_repository_1.reviewRepository.update(id, data);
        return this.formatReview(updated);
    }
    async deleteReview(id) {
        const review = await review_repository_1.reviewRepository.delete(id);
        if (!review)
            throw new AppError_1.AppError('REVIEW_NOT_FOUND', 404);
    }
    async toggleApproval(id, approved) {
        const review = await review_repository_1.reviewRepository.findById(id);
        if (!review)
            throw new AppError_1.AppError('REVIEW_NOT_FOUND', 404);
        const updated = await review_repository_1.reviewRepository.update(id, { approved });
        return this.formatReview(updated);
    }
}
exports.ReviewService = ReviewService;
exports.reviewService = new ReviewService();
