"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.reviewController = exports.ReviewController = void 0;
const review_service_1 = require("../services/review.service");
class ReviewController {
    async getPublicReviews(req, reply) {
        const result = await review_service_1.reviewService.getPublicReviews();
        return reply.send(result);
    }
    async getAllReviews(req, reply) {
        const result = await review_service_1.reviewService.getAllReviews();
        return reply.send(result);
    }
    async create(req, reply) {
        // Check if user is authenticated (attached by auth middleware if present)
        // For the public endpoint, usually no auth is required, but if an admin posts, it acts differently
        // In Fastify with jwt, req.user is set if verified.
        // But the public create route might not have auth guard.
        // We can check `req.user` existence if we make the route optional auth or check it manually.
        // For now, let's assume 'isAuthenticated' is determined by presence of req.user
        const isAuthenticated = !!(req.user);
        const result = await review_service_1.reviewService.addReview(req.body, isAuthenticated);
        return reply.code(201).send(result);
    }
    async update(req, reply) {
        const { reviewId } = req.params;
        const result = await review_service_1.reviewService.updateReview(reviewId, req.body);
        return reply.send(result);
    }
    async delete(req, reply) {
        const { reviewId } = req.params;
        await review_service_1.reviewService.deleteReview(reviewId);
        return reply.code(204).send();
    }
    async toggleApproval(req, reply) {
        const { reviewId } = req.params;
        const { approved } = req.body;
        const result = await review_service_1.reviewService.toggleApproval(reviewId, approved);
        return reply.send(result);
    }
}
exports.ReviewController = ReviewController;
exports.reviewController = new ReviewController();
