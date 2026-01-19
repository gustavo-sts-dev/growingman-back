"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.reviewRoutes = reviewRoutes;
const review_controller_1 = require("./controllers/review.controller");
const review_schema_1 = require("./schemas/review.schema");
async function reviewRoutes(app) {
    // Public endpoint
    app.get('/public', {
        schema: {
            tags: ['Reviews'],
            summary: 'Get public reviews',
        }
    }, review_controller_1.reviewController.getPublicReviews);
    app.post('/', {
        // Optional auth for auto-approval?
        // If we want to support admin posting as approved, we might need a way to detect it.
        // But standard user posting is purely public.
        schema: {
            tags: ['Reviews'],
            summary: 'Create a new review',
            body: review_schema_1.createReviewSchema
        }
    }, review_controller_1.reviewController.create);
    // Admin endpoints - guarded by auth
    app.register(async (protectedRoutes) => {
        protectedRoutes.addHook('onRequest', app.authenticate);
        protectedRoutes.get('/', {
            schema: {
                tags: ['Reviews'],
                summary: 'Get all reviews (Admin)',
                security: [{ bearerAuth: [] }]
            }
        }, review_controller_1.reviewController.getAllReviews);
        protectedRoutes.put('/:reviewId', {
            schema: {
                tags: ['Reviews'],
                summary: 'Update review',
                params: review_schema_1.reviewIdParamSchema,
                body: review_schema_1.updateReviewSchema,
                security: [{ bearerAuth: [] }]
            }
        }, review_controller_1.reviewController.update);
        protectedRoutes.delete('/:reviewId', {
            schema: {
                tags: ['Reviews'],
                summary: 'Delete review',
                params: review_schema_1.reviewIdParamSchema,
                security: [{ bearerAuth: [] }]
            }
        }, review_controller_1.reviewController.delete);
        protectedRoutes.patch('/:reviewId/approval', {
            schema: {
                tags: ['Reviews'],
                summary: 'Toggle review approval',
                params: review_schema_1.reviewIdParamSchema,
                body: review_schema_1.requestReviewSchema,
                security: [{ bearerAuth: [] }]
            }
        }, review_controller_1.reviewController.toggleApproval);
    });
}
