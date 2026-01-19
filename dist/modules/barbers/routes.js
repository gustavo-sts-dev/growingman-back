"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.barberRoutes = barberRoutes;
const barber_controller_1 = require("./controllers/barber.controller");
const barber_schema_1 = require("./schemas/barber.schema");
async function barberRoutes(app) {
    // Public Routes (if needed, e.g. listing barbers for booking)
    // Currently protecting everything as requested or standard practice for admin panel.
    // Actually, listing barbers might need to be public for customers? 
    // Let's protect management routes.
    app.get('/', {
        schema: {
            tags: ['Barbers'],
            summary: 'List all barbers',
            querystring: barber_schema_1.barberFilterSchema,
        },
    }, barber_controller_1.barberController.list);
    app.get('/:barberId', {
        schema: {
            tags: ['Barbers'],
            summary: 'Get barber by ID',
            params: barber_schema_1.barberIdParamSchema,
        },
    }, barber_controller_1.barberController.getById);
    // Protected Management Routes
    app.register(async (protectedRoutes) => {
        protectedRoutes.addHook('onRequest', app.authenticate);
        protectedRoutes.post('/', {
            schema: {
                tags: ['Barbers'],
                summary: 'Create a new barber',
                body: barber_schema_1.createBarberSchema,
                security: [{ bearerAuth: [] }]
            },
        }, barber_controller_1.barberController.create);
        protectedRoutes.put('/:barberId', {
            schema: {
                tags: ['Barbers'],
                summary: 'Update a barber',
                params: barber_schema_1.barberIdParamSchema,
                body: barber_schema_1.updateBarberSchema,
                security: [{ bearerAuth: [] }]
            },
        }, barber_controller_1.barberController.update);
        protectedRoutes.delete('/:barberId', {
            schema: {
                tags: ['Barbers'],
                summary: 'Delete a barber',
                params: barber_schema_1.barberIdParamSchema,
                security: [{ bearerAuth: [] }]
            },
        }, barber_controller_1.barberController.delete);
    });
}
