"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.reviewRoutes = reviewRoutes;
const review_controller_1 = require("./controllers/review.controller");
const review_schema_1 = require("./schemas/review.schema");
async function reviewRoutes(app) {
    app.get('/public', {
        schema: {
            tags: ['Reviews'],
            summary: 'Get public reviews',
        }
    }, review_controller_1.reviewController.getPublicReviews);
    app.post('/', {
        schema: {
            tags: ['Reviews'],
            summary: 'Create a new review',
            body: review_schema_1.createReviewSchema
        }
    }, review_controller_1.reviewController.create);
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
