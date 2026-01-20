"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.blockedSlotService = exports.BlockedSlotService = void 0;
const blocked_slot_repository_1 = require("../repositories/blocked-slot.repository");
const barber_repository_1 = require("../../barbers/repositories/barber.repository");
const AppError_1 = require("../../../shared/errors/AppError");
class BlockedSlotService {
    async create(data, userId) {
        const barber = await barber_repository_1.barberRepository.findById(data.barberId);
        if (!barber)
            throw new AppError_1.AppError('Barber not found', 404);
        return await blocked_slot_repository_1.blockedSlotRepository.create({
            ...data,
            createdBy: userId
        });
    }
    async list(filters) {
        if (filters.barberId && filters.date) {
            return await blocked_slot_repository_1.blockedSlotRepository.findByBarberAndDate(filters.barberId, new Date(filters.date));
        }
        if (filters.barberId) {
            throw new AppError_1.AppError('Date is required to list blocked slots', 400);
        }
        throw new AppError_1.AppError('BarberId and Date are required', 400);
    }
    async delete(id) {
        const deleted = await blocked_slot_repository_1.blockedSlotRepository.delete(id);
        if (!deleted)
            throw new AppError_1.AppError('Blocked slot not found', 404);
        return deleted;
    }
}
exports.BlockedSlotService = BlockedSlotService;
exports.blockedSlotService = new BlockedSlotService();
