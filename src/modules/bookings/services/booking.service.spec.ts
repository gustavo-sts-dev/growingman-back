import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BookingService } from './booking.service';
import { bookingRepository } from '../repositories/booking.repository';
import { blockedSlotRepository } from '../repositories/blocked-slot.repository';
import { serviceRepository } from '../../services/repositories/service.repository';
import { barberRepository } from '../../barbers/repositories/barber.repository';
import { AppError } from '../../../shared/errors/AppError';

// Mocks
vi.mock('../repositories/booking.repository', () => ({
  bookingRepository: {
    findOverlapping: vi.fn(),
    create: vi.fn(),
    findById: vi.fn(),
    findAll: vi.fn(),
  },
}));

vi.mock('../repositories/blocked-slot.repository', () => ({
  blockedSlotRepository: {
    findByBarberAndDate: vi.fn(),
  },
}));

vi.mock('../../services/repositories/service.repository', () => ({
  serviceRepository: {
    findById: vi.fn(),
  },
}));

vi.mock('../../barbers/repositories/barber.repository', () => ({
  barberRepository: {
    findById: vi.fn(),
  },
}));

vi.mock('../../../shared/services/google-calendar.service', () => ({
  googleCalendarService: {
    createEvent: vi.fn(),
    deleteEvent: vi.fn(),
  },
}));

vi.mock('../models/booking.model', () => ({
  Booking: {
    findById: vi.fn(),
    findByIdAndUpdate: vi.fn(),
    aggregate: vi.fn(),
    find: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    populate: vi.fn().mockReturnThis(),
    lean: vi.fn().mockReturnValue([]),
  }
}));

// Mock auxiliar para timezone
vi.mock('../../../shared/utils/timezone', async () => {
  const actual = await vi.importActual('../../../shared/utils/timezone');
  return {
    ...actual,
    getBrazilianNow: vi.fn().mockReturnValue(new Date('2026-02-02T10:00:00-03:00')),
    getBrazilianYMD: vi.fn().mockReturnValue('2026-02-02'),
    // Mantemos parseBrazilianDate original pois é utilitário puro
  };
});

describe('BookingService', () => {
  let bookingService: BookingService;

  beforeEach(() => {
    vi.clearAllMocks();
    bookingService = new BookingService();
  });

  describe('create', () => {
    it('should create a booking successfully', async () => {
      // Mock data
      const mockBarber = { _id: 'barber-id', isActive: true };
      const mockService = { _id: 'service-id', isActive: true, price: 50, duration: 30 };
      const mockBooking = { ...mockService, ...mockBarber, _id: 'booking-id' };

      // Setup mocks
      vi.mocked(barberRepository.findById).mockResolvedValue(mockBarber as any);
      vi.mocked(serviceRepository.findById).mockResolvedValue(mockService as any);
      vi.mocked(bookingRepository.findOverlapping).mockResolvedValue(null); // NULL indica sem sobreposição
      vi.mocked(blockedSlotRepository.findByBarberAndDate).mockResolvedValue([]);
      vi.mocked(bookingRepository.create).mockResolvedValue(mockBooking as any);

      const result = await bookingService.create({
        barberId: 'barber-id',
        serviceId: 'service-id',
        date: '2026-02-03', // Data válida (amanhã)
        time: '14:00',
        customerName: 'Customer',
        customerPhone: '123456789'
      });

      expect(result).toBeDefined();
      expect(bookingRepository.create).toHaveBeenCalled();
    });

    it('should throw error if barber not found', async () => {
      vi.mocked(barberRepository.findById).mockResolvedValue(null);
      vi.mocked(serviceRepository.findById).mockResolvedValue({} as any);

      await expect(bookingService.create({
        barberId: 'barber-id',
        serviceId: 'service-id',
        date: '2026-02-03',
        time: '14:00'
      })).rejects.toBeInstanceOf(AppError);
    });

    it('should throw error if time slot is overlapping', async () => {
      const mockBarber = { _id: 'barber-id', isActive: true };
      const mockService = { _id: 'service-id', isActive: true };

      vi.mocked(barberRepository.findById).mockResolvedValue(mockBarber as any);
      vi.mocked(serviceRepository.findById).mockResolvedValue(mockService as any);
      // Retornar um objeto para simular conflito
      vi.mocked(bookingRepository.findOverlapping).mockResolvedValue({ _id: 'conflict' } as any); // Ocupado

      await expect(bookingService.create({
        barberId: 'barber-id',
        serviceId: 'service-id',
        date: '2026-02-03',
        time: '14:00'
      })).rejects.toThrow('Time slot already occupied');
    });

    it('should throw error if date is too far in the future', async () => {
      // Tentar agendar para 30 dias no futuro (max é 7)
      await expect(bookingService.create({
        barberId: 'barber-id',
        serviceId: 'service-id',
        date: '2026-03-03',
        time: '14:00'
      })).rejects.toThrow(/dias de antecedência/);
    });
  });
});
