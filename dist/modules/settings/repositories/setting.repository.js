"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.settingRepository = exports.SettingRepository = void 0;
const setting_model_1 = require("../models/setting.model");
class SettingRepository {
    async get(key) {
        return await setting_model_1.Setting.findOne({ key });
    }
    async getValue(key, defaultValue = null) {
        const setting = await setting_model_1.Setting.findOne({ key });
        return setting ? setting.value : defaultValue;
    }
    async set(key, value, updatedBy, description = '') {
        return await setting_model_1.Setting.findOneAndUpdate({ key }, {
            value,
            updatedBy,
            description,
            updatedAt: new Date()
        }, { upsert: true, new: true });
    }
    async getAll() {
        return await setting_model_1.Setting.find({}).populate('updatedBy', 'fullName');
    }
}
exports.SettingRepository = SettingRepository;
exports.settingRepository = new SettingRepository();
