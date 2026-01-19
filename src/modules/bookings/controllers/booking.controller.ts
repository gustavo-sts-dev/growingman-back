import { FastifyReply, FastifyRequest, RouteGenericInterface } from 'fastify';
import { bookingService } from '../services/booking.service';
import { createBookingSchema, updateBookingStatusSchema, bookingFilterSchema } from '../schemas/booking.schema';
import { z } from 'zod';
import { ZodTypeProvider } from 'fastify-type-provider-zod';

// Relaxed type to avoid strict ZodTypeProvider inference mismatches in separated controller files
type BookingRequest<T extends RouteGenericInterface = RouteGenericInterface> = FastifyRequest<T, any, any, any, ZodTypeProvider>;

export class BookingController {
  create = async (req: BookingRequest<{ Body: z.infer<typeof createBookingSchema> }>, reply: FastifyReply) => {
    const booking = await bookingService.create(req.body);
    return reply.code(201).send(booking);
  }

  getById = async (req: BookingRequest<{ Params: { bookingId: string } }>, reply: FastifyReply) => {
    const { bookingId } = req.params;
    const booking = await bookingService.getById(bookingId);
    if (!booking) {
      return reply.code(404).send({ message: 'Booking not found' });
    }
    return reply.send(booking);
  }

  list = async (req: BookingRequest<{ Querystring: z.infer<typeof bookingFilterSchema> }>, reply: FastifyReply) => {
    const user = req.user as any;
    const result = await bookingService.list(req.query, user);
    return reply.send(result);
  }

  updateStatus = async (req: BookingRequest<{ Params: { bookingId: string }, Body: z.infer<typeof updateBookingStatusSchema> }>, reply: FastifyReply) => {
    const { bookingId } = req.params;
    const { status, cancellationReason } = req.body;
    const result = await bookingService.updateStatus(bookingId, status, cancellationReason);
    return reply.send(result);
  }

  cancel = async (req: BookingRequest<{ Params: { bookingId: string }, Body: { cancellationReason?: string } }>, reply: FastifyReply) => {
    const { bookingId } = req.params;
    const { cancellationReason } = req.body;
    const result = await bookingService.cancel(bookingId, cancellationReason);
    return reply.send(result);
  }

  checkAvailability = async (req: BookingRequest<{ Querystring: { barberId: string, date: string, serviceId?: string } }>, reply: FastifyReply) => {
    const { barberId, date, serviceId } = req.query;
    const result = await bookingService.checkAvailability(barberId, date, serviceId);
    return reply.send(result);
  }

  getCustomers = async (req: BookingRequest<{ Querystring: { page: number; limit: number; search?: string } }>, reply: FastifyReply) => {
    const { page = 1, limit = 20, search } = req.query;
    const user = req.user as any;
    const result = await bookingService.getCustomers({ page: Number(page), limit: Number(limit), search }, user);
    return reply.send(result);
  }
}

export const bookingController = new BookingController();
