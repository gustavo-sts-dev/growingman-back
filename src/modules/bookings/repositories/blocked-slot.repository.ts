import { BlockedSlot } from '../models/blocked-slot.model';

export class BlockedSlotRepository {
  async create(data: any) {
    return await BlockedSlot.create(data);
  }

  async findByBarberAndDate(barberId: string, date: Date) {
    const startOfDay = new Date(date);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(date);
    endOfDay.setHours(23, 59, 59, 999);

    // Check specific day blocks OR recurring blocks for this day of week
    const dayOfWeek = date.getDay();

    return await BlockedSlot.find({
      barberId,
      $or: [
        { date: { $gte: startOfDay, $lte: endOfDay }, isRecurring: false },
        { isRecurring: true, recurringDays: dayOfWeek }
      ]
    });
  }

  async delete(id: string) {
    return await BlockedSlot.findByIdAndDelete(id);
  }
}

export const blockedSlotRepository = new BlockedSlotRepository();
