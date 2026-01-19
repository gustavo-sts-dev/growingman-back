"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.settingService = exports.SettingService = void 0;
const setting_repository_1 = require("../repositories/setting.repository");
const AppError_1 = require("../../../shared/errors/AppError");
class SettingService {
    async getAllSettings() {
        const settings = await setting_repository_1.settingRepository.getAll();
        const result = {};
        settings.forEach(s => {
            result[s.key] = {
                value: s.value,
                description: s.description,
                updatedBy: s.updatedBy?.fullName || 'System',
                updatedAt: s.updatedAt
            };
        });
        return result;
    }
    async getSetting(key) {
        const setting = await setting_repository_1.settingRepository.get(key);
        if (!setting)
            throw new AppError_1.AppError('Setting not found', 404);
        return setting;
    }
    async updateSetting(key, value, currentUserId, description) {
        // Logic for specific keys validation could go here
        if (key === 'maxBarbers' && (typeof value !== 'number' || value < 1)) {
            throw new AppError_1.AppError('Invalid value for maxBarbers', 400);
        }
        return await setting_repository_1.settingRepository.set(key, value, currentUserId, description);
    }
}
exports.SettingService = SettingService;
exports.settingService = new SettingService();
