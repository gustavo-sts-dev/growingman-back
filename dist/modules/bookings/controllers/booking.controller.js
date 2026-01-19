"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.bookingController = exports.BookingController = void 0;
const booking_service_1 = require("../services/booking.service");
class BookingController {
    constructor() {
        this.create = async (req, reply) => {
            const booking = await booking_service_1.bookingService.create(req.body);
            return reply.code(201).send(booking);
        };
        this.getById = async (req, reply) => {
            const { bookingId } = req.params;
            const booking = await booking_service_1.bookingService.getById(bookingId);
            if (!booking) {
                return reply.code(404).send({ message: 'Booking not found' });
            }
            return reply.send(booking);
        };
        this.list = async (req, reply) => {
            const user = req.user;
            const result = await booking_service_1.bookingService.list(req.query, user);
            return reply.send(result);
        };
        this.updateStatus = async (req, reply) => {
            const { bookingId } = req.params;
            const { status, cancellationReason } = req.body;
            const result = await booking_service_1.bookingService.updateStatus(bookingId, status, cancellationReason);
            return reply.send(result);
        };
        this.cancel = async (req, reply) => {
            const { bookingId } = req.params;
            const { cancellationReason } = req.body?.cancellationReason;
            const result = await booking_service_1.bookingService.cancel(bookingId, cancellationReason);
            return reply.send(result);
        };
        this.checkAvailability = async (req, reply) => {
            const { barberId, date, serviceId } = req.query;
            const result = await booking_service_1.bookingService.checkAvailability(barberId, date, serviceId);
            return reply.send(result);
        };
        this.getCustomers = async (req, reply) => {
            const user = req.user;
            const query = req.query;
            const result = await booking_service_1.bookingService.getCustomers({
                page: query.page || 1,
                limit: query.limit || 20,
                search: query.search
            }, user);
            return reply.send(result);
        };
    }
}
exports.BookingController = BookingController;
exports.bookingController = new BookingController();
