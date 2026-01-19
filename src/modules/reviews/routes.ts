import { FastifyInstance } from 'fastify';
import { reviewController } from './controllers/review.controller';
import { createReviewSchema, updateReviewSchema, requestReviewSchema, reviewIdParamSchema } from './schemas/review.schema';

export async function reviewRoutes(app: FastifyInstance) {
  // Public endpoint
  app.get('/public', {
    schema: {
      tags: ['Reviews'],
      summary: 'Get public reviews',
    }
  }, reviewController.getPublicReviews);

  app.post('/', {
    // Optional auth for auto-approval?
    // If we want to support admin posting as approved, we might need a way to detect it.
    // But standard user posting is purely public.
    schema: {
      tags: ['Reviews'],
      summary: 'Create a new review',
      body: createReviewSchema
    }
  }, reviewController.create);

  // Admin endpoints - guarded by auth
  app.register(async (protectedRoutes) => {
    protectedRoutes.addHook('onRequest', app.authenticate);

    protectedRoutes.get('/', {
      schema: {
        tags: ['Reviews'],
        summary: 'Get all reviews (Admin)',
        security: [{ bearerAuth: [] }]
      }
    }, reviewController.getAllReviews);

    protectedRoutes.put('/:reviewId', {
      schema: {
        tags: ['Reviews'],
        summary: 'Update review',
        params: reviewIdParamSchema,
        body: updateReviewSchema,
        security: [{ bearerAuth: [] }]
      }
    }, reviewController.update);

    protectedRoutes.delete('/:reviewId', {
      schema: {
        tags: ['Reviews'],
        summary: 'Delete review',
        params: reviewIdParamSchema,
        security: [{ bearerAuth: [] }]
      }
    }, reviewController.delete);

    protectedRoutes.patch('/:reviewId/approval', {
      schema: {
        tags: ['Reviews'],
        summary: 'Toggle review approval',
        params: reviewIdParamSchema,
        body: requestReviewSchema,
        security: [{ bearerAuth: [] }]
      }
    }, reviewController.toggleApproval);
  });
}
