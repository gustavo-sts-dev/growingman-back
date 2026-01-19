"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.settingKeyParamSchema = exports.updateSettingSchema = void 0;
const zod_1 = require("zod");
exports.updateSettingSchema = zod_1.z.object({
    key: zod_1.z.string().min(1),
    value: zod_1.z.any(), // value can be anything (number, boolean, string)
    description: zod_1.z.string().optional()
});
exports.settingKeyParamSchema = zod_1.z.object({
    key: zod_1.z.string()
});
