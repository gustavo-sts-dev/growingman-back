import { serviceRepository } from '../repositories/service.repository';
import { AppError } from '../../../shared/errors/AppError';
import { IService } from '../models/service.model';

export class ServiceService {
  async getAll(filters: Partial<IService>) {
    return await serviceRepository.findAll(filters);
  }

  async getById(id: string) {
    const service = await serviceRepository.findById(id);
    if (!service) throw new AppError('Service not found', 404);
    return service;
  }

  async create(data: Partial<IService>) {
    const existing = await serviceRepository.findByName(data.name!);
    if (existing) throw new AppError('Service with this name already exists', 409);

    return await serviceRepository.create(data);
  }

  async update(id: string, data: Partial<IService>) {
    const service = await serviceRepository.findById(id);
    if (!service) throw new AppError('Service not found', 404);

    if (data.name) {
      const existing = await serviceRepository.findByName(data.name, id);
      if (existing) throw new AppError('Service with this name already exists', 409);
    }

    return await serviceRepository.update(id, data);
  }

  async delete(id: string) {
    const service = await serviceRepository.findById(id);
    if (!service) throw new AppError('Service not found', 404);

    // Check for active bookings here (need BookRepository, implementing later)
    // For now, assuming no bookings check or using a placeholder
    // const hasBookings = await bookRepository.countActiveByServiceId(id);
    // if (hasBookings > 0) throw new AppError('Service has active bookings', 400);

    await serviceRepository.delete(id);
  }
}

export const serviceService = new ServiceService();
