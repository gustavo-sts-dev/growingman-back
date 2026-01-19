"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.barberController = exports.BarberController = void 0;
const barber_service_1 = require("../services/barber.service");
class BarberController {
    async list(req, reply) {
        const result = await barber_service_1.barberService.list(req.query);
        return reply.send(result);
    }
    async getById(req, reply) {
        const { barberId } = req.params;
        const result = await barber_service_1.barberService.getById(barberId);
        return reply.send(result);
    }
    async getStats(req, reply) {
        const { barberId } = req.params;
        const result = await barber_service_1.barberService.getStats(barberId);
        return reply.send(result);
    }
    async create(req, reply) {
        const result = await barber_service_1.barberService.create(req.body);
        return reply.code(201).send(result);
    }
    async update(req, reply) {
        const { barberId } = req.params;
        // TODO: Get current user ID from JWT token in request
        const currentUserId = undefined;
        const result = await barber_service_1.barberService.update(barberId, req.body, currentUserId);
        return reply.send(result);
    }
    async delete(req, reply) {
        const { barberId } = req.params;
        // TODO: Get current user ID from JWT token in request
        const currentUserId = undefined;
        await barber_service_1.barberService.delete(barberId, currentUserId);
        return reply.code(204).send();
    }
}
exports.BarberController = BarberController;
exports.barberController = new BarberController();
