"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.blockedSlotRepository = exports.BlockedSlotRepository = void 0;
const blocked_slot_model_1 = require("../models/blocked-slot.model");
class BlockedSlotRepository {
    async create(data) {
        return await blocked_slot_model_1.BlockedSlot.create(data);
    }
    async findByBarberAndDate(barberId, date) {
        const startOfDay = new Date(date);
        startOfDay.setHours(0, 0, 0, 0);
        const endOfDay = new Date(date);
        endOfDay.setHours(23, 59, 59, 999);
        // Check specific day blocks OR recurring blocks for this day of week
        const dayOfWeek = date.getDay();
        return await blocked_slot_model_1.BlockedSlot.find({
            barberId,
            $or: [
                { date: { $gte: startOfDay, $lte: endOfDay }, isRecurring: false },
                { isRecurring: true, recurringDays: dayOfWeek }
            ]
        });
    }
    async delete(id) {
        return await blocked_slot_model_1.BlockedSlot.findByIdAndDelete(id);
    }
}
exports.BlockedSlotRepository = BlockedSlotRepository;
exports.blockedSlotRepository = new BlockedSlotRepository();
