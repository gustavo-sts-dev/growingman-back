import { FastifyReply, FastifyRequest } from 'fastify';
import { bookingService } from '../services/booking.service';
import { createBookingSchema, updateBookingStatusSchema, bookingFilterSchema } from '../schemas/booking.schema';
import { z } from 'zod';

export class BookingController {
  create = async (req: FastifyRequest, reply: FastifyReply) => {
    const booking = await bookingService.create(req.body as z.infer<typeof createBookingSchema>);
    return reply.code(201).send(booking);
  }

  getById = async (req: FastifyRequest, reply: FastifyReply) => {
    const { bookingId } = req.params as { bookingId: string };
    const booking = await bookingService.getById(bookingId);
    if (!booking) {
      return reply.code(404).send({ message: 'Booking not found' });
    }
    return reply.send(booking);
  }

  list = async (req: FastifyRequest, reply: FastifyReply) => {
    const user = req.user as any;
    const result = await bookingService.list(req.query as z.infer<typeof bookingFilterSchema>, user);
    return reply.send(result);
  }

  updateStatus = async (req: FastifyRequest, reply: FastifyReply) => {
    const { bookingId } = req.params as { bookingId: string };
    const { status, cancellationReason } = req.body as z.infer<typeof updateBookingStatusSchema>;
    const result = await bookingService.updateStatus(bookingId, status, cancellationReason);
    return reply.send(result);
  }

  cancel = async (req: FastifyRequest, reply: FastifyReply) => {
    const { bookingId } = req.params as { bookingId: string };
    const { cancellationReason } = (req.body as any)?.cancellationReason;
    const result = await bookingService.cancel(bookingId, cancellationReason);
    return reply.send(result);
  }

  checkAvailability = async (req: FastifyRequest, reply: FastifyReply) => {
    const { barberId, date, serviceId } = req.query as { barberId: string, date: string, serviceId?: string };
    const result = await bookingService.checkAvailability(barberId, date, serviceId);
    return reply.send(result);
  }

  getCustomers = async (req: FastifyRequest, reply: FastifyReply) => {
    const user = req.user as any;
    const query = req.query as { page?: number, limit?: number, search?: string };
    const result = await bookingService.getCustomers({
      page: query.page || 1,
      limit: query.limit || 20,
      search: query.search
    }, user);
    return reply.send(result);
  }
}

export const bookingController = new BookingController();
