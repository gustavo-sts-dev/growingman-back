import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthService } from './auth.service';
import { barberRepository } from '../../barbers/repositories/barber.repository';
import { AppError } from '../../../shared/errors/AppError';

// Mock dos repositórios
vi.mock('../../barbers/repositories/barber.repository', () => ({
  barberRepository: {
    findByEmail: vi.fn(),
    updateLastLogin: vi.fn(),
  },
}));

vi.mock('../models/token.model', () => ({
  RefreshToken: {
    create: vi.fn(),
    deleteOne: vi.fn(),
    findOne: vi.fn(),
    find: vi.fn().mockReturnValue({
      sort: vi.fn().mockReturnValue({
        skip: vi.fn().mockResolvedValue([]), // Retorna Promise vazia no final da cadeia
      }),
    }),
    deleteMany: vi.fn(),
  },
  BlacklistedToken: {
    create: vi.fn(),
  }
}));

// Mock do Fastify e JWT
const mockJwt = {
  sign: vi.fn().mockReturnValue('mock-token'),
  verify: vi.fn(),
};

const mockApp = {
  jwt: mockJwt,
} as any;

describe('AuthService', () => {
  let authService: AuthService;

  beforeEach(() => {
    vi.clearAllMocks();
    authService = new AuthService(mockApp);
  });

  describe('login', () => {
    it('should authenticate user with valid credentials', async () => {
      const mockBarber = {
        _id: 'barber-id',
        fullName: 'John Doe',
        email: 'john@example.com',
        role: 'barber',
        isActive: true,
        comparePassword: vi.fn().mockResolvedValue(true),
      };

      vi.mocked(barberRepository.findByEmail).mockResolvedValue(mockBarber as any);

      const result = await authService.login(
        { email: 'john@example.com', password: 'password123' },
        'user-agent',
        '127.0.0.1'
      );

      expect(result).toHaveProperty('token', 'mock-token');
      expect(result.user).toEqual({
        id: 'barber-id',
        name: 'John Doe',
        email: 'john@example.com',
        role: 'barber',
      });
      expect(barberRepository.updateLastLogin).toHaveBeenCalledWith('barber-id');
    });

    it('should throw error for invalid email', async () => {
      vi.mocked(barberRepository.findByEmail).mockResolvedValue(null);

      await expect(
        authService.login(
          { email: 'invalid@example.com', password: 'password123' },
          'user-agent',
          '127.0.0.1'
        )
      ).rejects.toBeInstanceOf(AppError);
    });

    it('should throw error for invalid password', async () => {
      const mockBarber = {
        _id: 'barber-id',
        isActive: true,
        comparePassword: vi.fn().mockResolvedValue(false),
      };

      vi.mocked(barberRepository.findByEmail).mockResolvedValue(mockBarber as any);

      await expect(
        authService.login(
          { email: 'john@example.com', password: 'wrongpassword' },
          'user-agent',
          '127.0.0.1'
        )
      ).rejects.toBeInstanceOf(AppError);
    });

    it('should throw error if barber is inactive', async () => {
      const mockBarber = {
        _id: 'barber-id',
        isActive: false,
      };

      vi.mocked(barberRepository.findByEmail).mockResolvedValue(mockBarber as any);

      await expect(
        authService.login(
          { email: 'john@example.com', password: 'any' },
          'user-agent',
          '127.0.0.1'
        )
      ).rejects.toBeInstanceOf(AppError);
    })
  });
});
