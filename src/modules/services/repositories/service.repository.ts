import { Service, IService } from '../models/service.model';

export class ServiceRepository {
  async findAll(filters: Partial<IService>) {
    const query: any = {};
    if (filters.isActive !== undefined) query.isActive = filters.isActive;
    if (filters.category) query.category = filters.category;
    if (filters.name) query.name = { $regex: filters.name, $options: 'i' };

    return await Service.find(query).sort({ category: 1, name: 1 });
  }

  async findById(id: string) {
    return await Service.findById(id);
  }

  async findByName(name: string, excludeId?: string) {
    const query: any = { name };
    if (excludeId) query._id = { $ne: excludeId };
    return await Service.findOne(query);
  }

  async create(data: Partial<IService>) {
    return await Service.create(data);
  }

  async update(id: string, data: Partial<IService>) {
    return await Service.findByIdAndUpdate(id, data, { new: true });
  }

  async delete(id: string) {
    return await Service.findByIdAndDelete(id);
  }

  async insertMany(data: Partial<IService>[]) {
    return await Service.insertMany(data);
  }
}

export const serviceRepository = new ServiceRepository();
