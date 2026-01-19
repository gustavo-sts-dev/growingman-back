"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.errorHandler = errorHandler;
const AppError_1 = require("./AppError");
const zod_1 = require("zod");
function errorHandler(error, request, reply) {
    if (error instanceof AppError_1.AppError) {
        return reply.status(error.statusCode).send({
            statusCode: error.statusCode,
            error: 'Bad Request',
            message: error.message,
        });
    }
    if (error instanceof zod_1.ZodError) {
        return reply.status(400).send({
            statusCode: 400,
            error: 'Validation Error',
            message: 'Invalid input data',
            issues: error.format(),
        });
    }
    // Fastify validation errors
    if (error.validation) {
        return reply.status(400).send({
            statusCode: 400,
            error: 'Validation Error',
            message: error.message,
        });
    }
    // Handle MongoDB Duplicate Key Error
    if (error.code === 11000) {
        return reply.status(409).send({
            statusCode: 409,
            error: 'Conflict',
            message: 'Duplicate entry found.',
        });
    }
    console.error(error); // Log internal server errors
    return reply.status(500).send({
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'Internal server error',
    });
}
