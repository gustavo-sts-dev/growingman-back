"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.serviceRepository = exports.ServiceRepository = void 0;
const service_model_1 = require("../models/service.model");
class ServiceRepository {
    async findAll(filters) {
        const query = {};
        if (filters.isActive !== undefined)
            query.isActive = filters.isActive;
        if (filters.category)
            query.category = filters.category;
        if (filters.name)
            query.name = { $regex: filters.name, $options: 'i' };
        return await service_model_1.Service.find(query).sort({ category: 1, name: 1 });
    }
    async findById(id) {
        return await service_model_1.Service.findById(id);
    }
    async findByName(name, excludeId) {
        const query = { name };
        if (excludeId)
            query._id = { $ne: excludeId };
        return await service_model_1.Service.findOne(query);
    }
    async create(data) {
        return await service_model_1.Service.create(data);
    }
    async update(id, data) {
        return await service_model_1.Service.findByIdAndUpdate(id, data, { new: true });
    }
    async delete(id) {
        return await service_model_1.Service.findByIdAndDelete(id);
    }
    async insertMany(data) {
        return await service_model_1.Service.insertMany(data);
    }
}
exports.ServiceRepository = ServiceRepository;
exports.serviceRepository = new ServiceRepository();
