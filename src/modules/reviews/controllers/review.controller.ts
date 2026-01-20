import { FastifyReply, FastifyRequest } from 'fastify';
import { reviewService } from '../services/review.service';
import { createReviewSchema, updateReviewSchema, requestReviewSchema } from '../schemas/review.schema';
import { z } from 'zod';

export class ReviewController {
  async getPublicReviews(req: FastifyRequest, reply: FastifyReply) {
    const result = await reviewService.getPublicReviews();
    return reply.send(result);
  }

  async getAllReviews(req: FastifyRequest, reply: FastifyReply) {
    const result = await reviewService.getAllReviews();
    return reply.send(result);
  }

  async create(req: FastifyRequest<{ Body: z.infer<typeof createReviewSchema> }>, reply: FastifyReply) {

    const isAuthenticated = !!(req.user);
    const result = await reviewService.addReview(req.body as any, isAuthenticated);
    return reply.code(201).send(result);
  }

  async update(req: FastifyRequest<{ Params: { reviewId: string }, Body: z.infer<typeof updateReviewSchema> }>, reply: FastifyReply) {
    const { reviewId } = req.params;
    const result = await reviewService.updateReview(reviewId, req.body as any);
    return reply.send(result);
  }

  async delete(req: FastifyRequest<{ Params: { reviewId: string } }>, reply: FastifyReply) {
    const { reviewId } = req.params;
    await reviewService.deleteReview(reviewId);
    return reply.code(204).send();
  }

  async toggleApproval(req: FastifyRequest<{ Params: { reviewId: string }, Body: z.infer<typeof requestReviewSchema> }>, reply: FastifyReply) {
    const { reviewId } = req.params;
    const { approved } = req.body;
    const result = await reviewService.toggleApproval(reviewId, approved);
    return reply.send(result);
  }
}

export const reviewController = new ReviewController();
