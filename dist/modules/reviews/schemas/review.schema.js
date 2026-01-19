"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.reviewIdParamSchema = exports.requestReviewSchema = exports.updateReviewSchema = exports.createReviewSchema = void 0;
const zod_1 = require("zod");
exports.createReviewSchema = zod_1.z.object({
    name: zod_1.z.string().min(1).max(100),
    rating: zod_1.z.number().int().min(1).max(5),
    comment: zod_1.z.string().min(1).max(500),
    source: zod_1.z.enum(['google_maps', 'website', 'facebook', 'instagram']).default('website'),
    approved: zod_1.z.boolean().optional(),
});
exports.updateReviewSchema = exports.createReviewSchema.partial().extend({
    approved: zod_1.z.boolean().optional() // Make sure approved is explicitly accessible for updates
});
exports.requestReviewSchema = zod_1.z.object({
    approved: zod_1.z.boolean()
});
exports.reviewIdParamSchema = zod_1.z.object({
    reviewId: zod_1.z.string()
});
