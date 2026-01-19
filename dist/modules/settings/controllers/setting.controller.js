"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.settingController = exports.SettingController = void 0;
const setting_service_1 = require("../services/setting.service");
class SettingController {
    async getAll(req, reply) {
        // Only admin? Usually yes.
        const result = await setting_service_1.settingService.getAllSettings();
        return reply.send(result);
    }
    async getByKey(req, reply) {
        const { key } = req.params;
        const result = await setting_service_1.settingService.getSetting(key);
        return reply.send(result);
    }
    async update(req, reply) {
        const { key, value, description } = req.body;
        // Assume auth gives us user
        const currentUserId = req.user.id;
        const result = await setting_service_1.settingService.updateSetting(key, value, currentUserId, description);
        return reply.send(result);
    }
}
exports.SettingController = SettingController;
exports.settingController = new SettingController();
