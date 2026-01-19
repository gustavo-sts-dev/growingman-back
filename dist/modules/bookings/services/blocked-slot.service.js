"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.blockedSlotService = exports.BlockedSlotService = void 0;
const blocked_slot_repository_1 = require("../repositories/blocked-slot.repository");
const barber_repository_1 = require("../../barbers/repositories/barber.repository");
const AppError_1 = require("../../../shared/errors/AppError");
class BlockedSlotService {
    async create(data, userId) {
        // Verify Barber exists
        const barber = await barber_repository_1.barberRepository.findById(data.barberId);
        if (!barber)
            throw new AppError_1.AppError('Barber not found', 404);
        // TODO: Verify if slot overlaps with existing BLOCK logic (optional, repository might handle or we allow overlap)
        // For now, straight creation.
        return await blocked_slot_repository_1.blockedSlotRepository.create({
            ...data,
            createdBy: userId
        });
    }
    async list(filters) {
        // Currently repository only has findByBarberAndDate. 
        // We might need a general find.
        // Let's implement a simple find in this service using Mongoose model directly if needed OR update repository.
        // For MVP "Block Slots" page, usually we show blocks for a selected barber and date range.
        if (filters.barberId && filters.date) {
            return await blocked_slot_repository_1.blockedSlotRepository.findByBarberAndDate(filters.barberId, new Date(filters.date));
        }
        // Fallback or error if filters insufficient? 
        // Let's assume the frontend will always pass barberId and date context or we fetch all for a barber.
        if (filters.barberId) {
            // Quick fix: fetch all for barber by using a wide date range or creating a method
            // Using direct model access here strictly for "list all for barber" might be needed if repo doesn't support it.
            // But for now, let's stick to the repository method.
            // It requires a date.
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
