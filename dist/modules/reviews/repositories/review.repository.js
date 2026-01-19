"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.reviewRepository = exports.ReviewRepository = void 0;
const review_model_1 = require("../models/review.model");
class ReviewRepository {
    async findAll(approvedOnly = false) {
        const query = {};
        if (approvedOnly) {
            query.approved = true;
        }
        return await review_model_1.Review.find(query).sort({ createdAt: -1 });
    }
    async findById(id) {
        return await review_model_1.Review.findById(id);
    }
    async findByName(name) {
        return await review_model_1.Review.findOne({
            name: { $regex: new RegExp(`^${name.trim()}$`, 'i') }
        });
    }
    async create(data) {
        return await review_model_1.Review.create(data);
    }
    async update(id, data) {
        return await review_model_1.Review.findByIdAndUpdate(id, data, { new: true });
    }
    async delete(id) {
        return await review_model_1.Review.findByIdAndDelete(id);
    }
    async getStatistics() {
        const stats = await review_model_1.Review.aggregate([
            {
                $group: {
                    _id: null,
                    totalReviews: { $sum: 1 },
                    averageRating: { $avg: '$rating' },
                    approvedCount: {
                        $sum: { $cond: ['$approved', 1, 0] }
                    }
                }
            }
        ]);
        return stats[0] || {
            totalReviews: 0,
            averageRating: 0,
            approvedCount: 0
        };
    }
}
exports.ReviewRepository = ReviewRepository;
exports.reviewRepository = new ReviewRepository();
