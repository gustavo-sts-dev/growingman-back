"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.serviceController = exports.ServiceController = void 0;
const service_service_1 = require("../services/service.service");
class ServiceController {
    async getAll(req, reply) {
        const filters = req.query; // Cast because validation happens in route
        const services = await service_service_1.serviceService.getAll(filters);
        return reply.send(services);
    }
    async getById(req, reply) {
        const { serviceId } = req.params;
        const service = await service_service_1.serviceService.getById(serviceId);
        return reply.send(service);
    }
    async create(req, reply) {
        const service = await service_service_1.serviceService.create(req.body);
        return reply.code(201).send(service);
    }
    async update(req, reply) {
        const { serviceId } = req.params;
        const service = await service_service_1.serviceService.update(serviceId, req.body);
        return reply.send(service);
    }
    async delete(req, reply) {
        const { serviceId } = req.params;
        await service_service_1.serviceService.delete(serviceId);
        return reply.code(204).send();
    }
}
exports.ServiceController = ServiceController;
exports.serviceController = new ServiceController();
