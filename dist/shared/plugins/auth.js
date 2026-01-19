"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.authPlugin = void 0;
const fastify_plugin_1 = __importDefault(require("fastify-plugin"));
const token_model_1 = require("../../modules/auth/models/token.model");
exports.authPlugin = (0, fastify_plugin_1.default)(async (app) => {
    app.decorate('authenticate', async (request, reply) => {
        try {
            const token = request.cookies.accessToken;
            if (!token) {
                throw new Error('Missing access token');
            }
            const decoded = await app.jwt.verify(token);
            request.user = decoded;
            // Check Blacklist
            const isBlacklisted = await token_model_1.BlacklistedToken.findOne({ token });
            if (isBlacklisted) {
                throw new Error('Token is blacklisted');
            }
        }
        catch (err) {
            reply.status(401).send({
                message: err instanceof Error ? err.message : 'Unauthorized',
                code: 'UNAUTHORIZED'
            });
        }
    });
});
