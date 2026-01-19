"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.settingRoutes = settingRoutes;
const setting_controller_1 = require("./controllers/setting.controller");
const setting_schema_1 = require("./schemas/setting.schema");
async function settingRoutes(app) {
    app.register(async (protectedRoutes) => {
        protectedRoutes.addHook('onRequest', app.authenticate);
        protectedRoutes.get('/', {
            schema: {
                tags: ['Settings'],
                summary: 'Get all system settings',
                security: [{ bearerAuth: [] }]
            }
        }, setting_controller_1.settingController.getAll);
        protectedRoutes.get('/:key', {
            schema: {
                tags: ['Settings'],
                summary: 'Get setting by key',
                params: setting_schema_1.settingKeyParamSchema,
                security: [{ bearerAuth: [] }]
            }
        }, setting_controller_1.settingController.getByKey);
        protectedRoutes.put('/', {
            onRequest: [app.authorize(['admin'])],
            schema: {
                tags: ['Settings'],
                summary: 'Update or create a setting (Admin only)',
                body: setting_schema_1.updateSettingSchema,
                security: [{ bearerAuth: [] }]
            }
        }, setting_controller_1.settingController.update);
    });
}
