import { Review, IReview } from '../models/review.model';

export class ReviewRepository {
  async findAll(approvedOnly = false) {
    const query: any = {};
    if (approvedOnly) {
      query.approved = true;
    }
    return await Review.find(query).sort({ createdAt: -1 });
  }

  async findById(id: string) {
    return await Review.findById(id);
  }

  async findByName(name: string) {
    return await Review.findOne({
      name: { $regex: new RegExp(`^${name.trim()}$`, 'i') }
    });
  }

  async create(data: Partial<IReview>) {
    return await Review.create(data);
  }

  async update(id: string, data: Partial<IReview>) {
    return await Review.findByIdAndUpdate(id, data, { new: true });
  }

  async delete(id: string) {
    return await Review.findByIdAndDelete(id);
  }

  async getStatistics() {
    const stats = await Review.aggregate([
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

export const reviewRepository = new ReviewRepository();
