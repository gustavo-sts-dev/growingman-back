
import { blockedSlotRepository } from '../repositories/blocked-slot.repository';
import { barberRepository } from '../../barbers/repositories/barber.repository';
import { AppError } from '../../../shared/errors/AppError';

export class BlockedSlotService {
  async create(data: any, userId: string) {
    // Verify Barber exists
    const barber = await barberRepository.findById(data.barberId);
    if (!barber) throw new AppError('Barber not found', 404);

    // TODO: Verify if slot overlaps with existing BLOCK logic (optional, repository might handle or we allow overlap)
    // For now, straight creation.

    return await blockedSlotRepository.create({
      ...data,
      createdBy: userId
    });
  }

  async list(filters: any) {
    // Currently repository only has findByBarberAndDate. 
    // We might need a general find.
    // Let's implement a simple find in this service using Mongoose model directly if needed OR update repository.
    // For MVP "Block Slots" page, usually we show blocks for a selected barber and date range.

    if (filters.barberId && filters.date) {
      return await blockedSlotRepository.findByBarberAndDate(filters.barberId, new Date(filters.date));
    }

    // Fallback or error if filters insufficient? 
    // Let's assume the frontend will always pass barberId and date context or we fetch all for a barber.
    if (filters.barberId) {
      // Quick fix: fetch all for barber by using a wide date range or creating a method
      // Using direct model access here strictly for "list all for barber" might be needed if repo doesn't support it.
      // But for now, let's stick to the repository method.
      // It requires a date.
      throw new AppError('Date is required to list blocked slots', 400);
    }

    throw new AppError('BarberId and Date are required', 400);
  }

  async delete(id: string) {
    const deleted = await blockedSlotRepository.delete(id);
    if (!deleted) throw new AppError('Blocked slot not found', 404);
    return deleted;
  }
}

export const blockedSlotService = new BlockedSlotService();
