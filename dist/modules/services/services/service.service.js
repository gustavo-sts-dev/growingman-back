"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.serviceService = exports.ServiceService = void 0;
const service_repository_1 = require("../repositories/service.repository");
const AppError_1 = require("../../../shared/errors/AppError");
class ServiceService {
    async getAll(filters) {
        return await service_repository_1.serviceRepository.findAll(filters);
    }
    async getById(id) {
        const service = await service_repository_1.serviceRepository.findById(id);
        if (!service)
            throw new AppError_1.AppError('Service not found', 404);
        return service;
    }
    async create(data) {
        const existing = await service_repository_1.serviceRepository.findByName(data.name);
        if (existing)
            throw new AppError_1.AppError('Service with this name already exists', 409);
        return await service_repository_1.serviceRepository.create(data);
    }
    async update(id, data) {
        const service = await service_repository_1.serviceRepository.findById(id);
        if (!service)
            throw new AppError_1.AppError('Service not found', 404);
        if (data.name) {
            const existing = await service_repository_1.serviceRepository.findByName(data.name, id);
            if (existing)
                throw new AppError_1.AppError('Service with this name already exists', 409);
        }
        return await service_repository_1.serviceRepository.update(id, data);
    }
    async delete(id) {
        const service = await service_repository_1.serviceRepository.findById(id);
        if (!service)
            throw new AppError_1.AppError('Service not found', 404);
        // Check for active bookings here (need BookRepository, implementing later)
        // For now, assuming no bookings check or using a placeholder
        // const hasBookings = await bookRepository.countActiveByServiceId(id);
        // if (hasBookings > 0) throw new AppError('Service has active bookings', 400);
        await service_repository_1.serviceRepository.delete(id);
    }
}
exports.ServiceService = ServiceService;
exports.serviceService = new ServiceService();
