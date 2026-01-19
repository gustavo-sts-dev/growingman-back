import { z } from 'zod';

export const createReviewSchema = z.object({
  name: z.string().min(1).max(100),
  rating: z.number().int().min(1).max(5),
  comment: z.string().min(1).max(500),
  source: z.enum(['google_maps', 'website', 'facebook', 'instagram']).default('website'),
  approved: z.boolean().optional(),
});

export const updateReviewSchema = createReviewSchema.partial().extend({
  approved: z.boolean().optional() // Make sure approved is explicitly accessible for updates
});

export const requestReviewSchema = z.object({
  approved: z.boolean()
});

export const reviewIdParamSchema = z.object({
  reviewId: z.string()
});
