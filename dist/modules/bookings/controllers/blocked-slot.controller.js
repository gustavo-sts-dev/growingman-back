"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.blockedSlotController = exports.BlockedSlotController = void 0;
const blocked_slot_service_1 = require("../services/blocked-slot.service");
class BlockedSlotController {
    async create(req, reply) {
        const data = req.body;
        // Assuming user ID is attached to request (need to verify auth middleware usage)
        // If not, we might need to pass it differently. 
        // In strict Clean Arch, controller extracts user from request.
        const user = req.user;
        // Fallback if req.user is string or object. 
        // Usually req.user.id or req.user._id
        const userId = user?.id || user?._id;
        const result = await blocked_slot_service_1.blockedSlotService.create(data, userId);
        return reply.status(201).send(result);
    }
    async list(req, reply) {
        const filters = req.query;
        const result = await blocked_slot_service_1.blockedSlotService.list(filters);
        return reply.send(result);
    }
    async delete(req, reply) {
        const { id } = req.params;
        await blocked_slot_service_1.blockedSlotService.delete(id);
        return reply.status(204).send();
    }
}
exports.BlockedSlotController = BlockedSlotController;
exports.blockedSlotController = new BlockedSlotController();
