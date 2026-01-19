"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.serviceRoutes = serviceRoutes;
const service_controller_1 = require("./controllers/service.controller");
const service_schema_1 = require("./schemas/service.schema");
async function serviceRoutes(app) {
    app.get('/', {
        schema: {
            tags: ['Services'],
            summary: 'List all services',
            querystring: service_schema_1.serviceFilterSchema,
        },
    }, service_controller_1.serviceController.getAll);
    app.get('/:serviceId', {
        schema: {
            tags: ['Services'],
            summary: 'Get service by ID',
            params: service_schema_1.serviceIdparamSchema,
        },
    }, service_controller_1.serviceController.getById);
    app.post('/', {
        schema: {
            tags: ['Services'],
            summary: 'Create a new service',
            body: service_schema_1.createServiceSchema,
        },
    }, service_controller_1.serviceController.create);
    app.put('/:serviceId', {
        schema: {
            tags: ['Services'],
            summary: 'Update a service',
            params: service_schema_1.serviceIdparamSchema,
            body: service_schema_1.updateServiceSchema,
        },
    }, service_controller_1.serviceController.update);
    app.delete('/:serviceId', {
        schema: {
            tags: ['Services'],
            summary: 'Delete a service',
            params: service_schema_1.serviceIdparamSchema,
        },
    }, service_controller_1.serviceController.delete);
}
