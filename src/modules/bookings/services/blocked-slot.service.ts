
import { blockedSlotRepository } from '../repositories/blocked-slot.repository';
import { barberRepository } from '../../barbers/repositories/barber.repository';
import { AppError } from '../../../shared/errors/AppError';

export class BlockedSlotService {
  async create(data: any, userId: string) {

    const barber = await barberRepository.findById(data.barberId);
    if (!barber) throw new AppError('Barber not found', 404);



    return await blockedSlotRepository.create({
      ...data,
      createdBy: userId
    });
  }

  async list(filters: any) {


    if (filters.barberId && filters.date) {
      return await blockedSlotRepository.findByBarberAndDate(filters.barberId, new Date(filters.date));
    }

    if (filters.barberId) {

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
