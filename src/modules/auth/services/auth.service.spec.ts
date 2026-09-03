import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthService } from './auth.service';
import { AppError } from '../../../shared/errors/AppError';
import { prisma } from '../../../shared/plugins/prisma';
import bcrypt from 'bcryptjs';
import { connectRedis } from '../../../config/redis-client';
import { emailService } from '../../../shared/services/email.service';

// Mock do Prisma (client estendido usado pelo service)
vi.mock('../../../shared/plugins/prisma', () => {
  // MESMA instância nos dois clients: os métodos de identidade do repositório
  // (findByEmail/findById/count/updatePasswordHash) passaram a usar `prismaBase`
  // — eles rodam antes de existir tenant para escopar — e os testes continuam
  // configurando por `prisma`.
  const user = {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  };
  return { prisma: { user }, prismaBase: { user } };
});

// Mock do bcryptjs (compare + hash)
vi.mock('bcryptjs', () => ({
  default: {
    compare: vi.fn(),
    hash: vi.fn(),
  },
}));

// Mock do Redis (connectRedis → cliente com get/set/del)
vi.mock('../../../config/redis-client', () => ({
  connectRedis: vi.fn(),
}));

// Mock do serviço de e-mail (Resend)
vi.mock('../../../shared/services/email.service', () => ({
  emailService: {
    send: vi.fn(),
  },
}));

// Mock do Fastify app (apenas o que o service usa: app.jwt.sign / verify)
const mockJwt = {
  sign: vi.fn().mockReturnValue('mock-token'),
  verify: vi.fn(),
};

const mockApp = {
  jwt: mockJwt,
} as any;

// Cliente Redis fake reutilizável nos testes.
const mockRedis = {
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
};

// Tipagem dos mocks para acesso confortável nos testes
const mockedPrisma = vi.mocked(prisma, true);
const mockedBcrypt = vi.mocked(bcrypt, true);
const mockedConnectRedis = vi.mocked(connectRedis);
const mockedEmailService = vi.mocked(emailService, true);

describe('AuthService', () => {
  let authService: AuthService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockJwt.sign.mockReturnValue('mock-token');
    // Defaults do Redis fake: resolve o cliente e devolve ok em set/del.
    mockRedis.get.mockReset();
    mockRedis.set.mockReset().mockResolvedValue('OK');
    mockRedis.del.mockReset().mockResolvedValue(1);
    mockedConnectRedis.mockResolvedValue(mockRedis as any);
    authService = new AuthService(mockApp);
  });

  describe('login', () => {
    it('should authenticate user with valid credentials', async () => {
      const mockUser = {
        id: 'user-id',
        name: 'John Doe',
        email: 'john@example.com',
        role: 'BARBER',
        tenant_id: 'tenant-1',
        password_hash: 'hashed-password',
      };

      mockedPrisma.user.findFirst.mockResolvedValue(mockUser as any);
      mockedBcrypt.compare.mockResolvedValue(true as never);

      const result = await authService.login(
        { email: 'john@example.com', password: 'password123' },
        'user-agent',
        '127.0.0.1'
      );

      expect(result).toHaveProperty('token', 'mock-token');
      expect(result).toHaveProperty('refreshToken', 'mock-token');
      expect(result.user).toEqual({
        id: 'user-id',
        name: 'John Doe',
        email: 'john@example.com',
        role: 'BARBER',
        tenantId: 'tenant-1',
      });
      expect(mockedPrisma.user.findFirst).toHaveBeenCalledWith({
        where: { email: 'john@example.com' },
      });
      expect(mockedBcrypt.compare).toHaveBeenCalledWith('password123', 'hashed-password');
    });

    it('should throw AppError for non-existent email', async () => {
      mockedPrisma.user.findFirst.mockResolvedValue(null as any);

      await expect(
        authService.login(
          { email: 'invalid@example.com', password: 'password123' },
          'user-agent',
          '127.0.0.1'
        )
      ).rejects.toBeInstanceOf(AppError);

      expect(mockedBcrypt.compare).not.toHaveBeenCalled();
    });

    it('should throw AppError when user has no password_hash', async () => {
      const mockUser = {
        id: 'user-id',
        name: 'Client',
        email: 'client@example.com',
        role: 'CLIENT',
        tenant_id: 'tenant-1',
        password_hash: null,
      };

      mockedPrisma.user.findFirst.mockResolvedValue(mockUser as any);

      await expect(
        authService.login(
          { email: 'client@example.com', password: 'password123' },
          'user-agent',
          '127.0.0.1'
        )
      ).rejects.toBeInstanceOf(AppError);

      expect(mockedBcrypt.compare).not.toHaveBeenCalled();
    });

    it('should throw AppError for invalid password', async () => {
      const mockUser = {
        id: 'admin-id',
        name: 'Admin',
        email: 'admin@example.com',
        role: 'TENANT_ADMIN',
        tenant_id: 'tenant-1',
        password_hash: 'hashed-password',
      };

      mockedPrisma.user.findFirst.mockResolvedValue(mockUser as any);
      mockedBcrypt.compare.mockResolvedValue(false as never);

      await expect(
        authService.login(
          { email: 'admin@example.com', password: 'wrongpassword' },
          'user-agent',
          '127.0.0.1'
        )
      ).rejects.toBeInstanceOf(AppError);
    });
  });

  describe('changePassword', () => {
    const userId = 'user-id';

    it('should update the hash when current password is valid', async () => {
      mockedPrisma.user.findUnique.mockResolvedValue({
        id: userId,
        password_hash: 'old-hash',
      } as any);
      mockedBcrypt.compare.mockResolvedValue(true as never);
      mockedBcrypt.hash.mockResolvedValue('new-hash' as never);

      const result = await authService.changePassword(userId, {
        currentPassword: 'oldpass',
        newPassword: 'newpass12345',
      });

      expect(mockedBcrypt.compare).toHaveBeenCalledWith('oldpass', 'old-hash');
      expect(mockedBcrypt.hash).toHaveBeenCalledWith('newpass12345', 10);
      expect(mockedPrisma.user.update).toHaveBeenCalledWith({
        where: { id: userId },
        data: { password_hash: 'new-hash' },
      });
      expect(result).toHaveProperty('message');
    });

    it('should throw 401 when current password is wrong', async () => {
      mockedPrisma.user.findUnique.mockResolvedValue({
        id: userId,
        password_hash: 'old-hash',
      } as any);
      mockedBcrypt.compare.mockResolvedValue(false as never);

      await expect(
        authService.changePassword(userId, {
          currentPassword: 'wrong',
          newPassword: 'newpass12345',
        })
      ).rejects.toBeInstanceOf(AppError);

      expect(mockedPrisma.user.update).not.toHaveBeenCalled();
    });

    it('should throw when user has no password_hash', async () => {
      mockedPrisma.user.findUnique.mockResolvedValue({
        id: userId,
        password_hash: null,
      } as any);

      await expect(
        authService.changePassword(userId, {
          currentPassword: 'x',
          newPassword: 'newpass12345',
        })
      ).rejects.toBeInstanceOf(AppError);

      expect(mockedBcrypt.compare).not.toHaveBeenCalled();
    });
  });

  describe('forgotPassword', () => {
    it('should generate token, store in Redis and send email for existing user', async () => {
      mockedPrisma.user.findFirst.mockResolvedValue({
        id: 'user-id',
        name: 'John',
        email: 'john@example.com',
      } as any);
      mockedEmailService.send.mockResolvedValue(true);

      const result = await authService.forgotPassword({ email: 'john@example.com' });

      // Chave pwreset:<token> → userId, com TTL de 30 min (1800s).
      expect(mockRedis.set).toHaveBeenCalledTimes(1);
      const [key, value, ex, ttl] = mockRedis.set.mock.calls[0];
      expect(key).toMatch(/^pwreset:/);
      expect(value).toBe('user-id');
      expect(ex).toBe('EX');
      expect(ttl).toBe(1800);
      expect(mockedEmailService.send).toHaveBeenCalledTimes(1);
      // Resposta genérica.
      expect(result).toHaveProperty('message');
    });

    it('should return the SAME generic message and NOT leak when email does not exist', async () => {
      mockedPrisma.user.findFirst.mockResolvedValue(null as any);

      const existing = await (async () => {
        mockedPrisma.user.findFirst.mockResolvedValueOnce({
          id: 'u', name: 'N', email: 'exists@example.com',
        } as any);
        mockedEmailService.send.mockResolvedValue(true);
        return authService.forgotPassword({ email: 'exists@example.com' });
      })();

      const missing = await authService.forgotPassword({ email: 'nobody@example.com' });

      // Mesma mensagem exista ou não o e-mail (não vaza existência).
      expect((await existing).message).toBe(missing.message);
      // Não gerou token nem enviou e-mail para o inexistente.
      // (o único set/send foi o do e-mail existente)
      expect(mockedEmailService.send).toHaveBeenCalledTimes(1);
    });

    it('should still return generic message (no throw) when Redis is unavailable', async () => {
      mockedPrisma.user.findFirst.mockResolvedValue({
        id: 'user-id', name: 'John', email: 'john@example.com',
      } as any);
      mockedConnectRedis.mockResolvedValue(undefined as any);

      const result = await authService.forgotPassword({ email: 'john@example.com' });

      expect(result).toHaveProperty('message');
      expect(mockedEmailService.send).not.toHaveBeenCalled();
    });
  });

  describe('resetPassword', () => {
    it('should reset password with a valid token and invalidate it', async () => {
      mockRedis.get.mockResolvedValue('user-id'); // token válido → userId
      mockedPrisma.user.findUnique.mockResolvedValue({ id: 'user-id' } as any);
      mockedBcrypt.hash.mockResolvedValue('new-hash' as never);

      const result = await authService.resetPassword({
        token: 'valid-token',
        newPassword: 'newpass12345',
      });

      expect(mockRedis.get).toHaveBeenCalledWith('pwreset:valid-token');
      expect(mockedBcrypt.hash).toHaveBeenCalledWith('newpass12345', 10);
      expect(mockedPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-id' },
        data: { password_hash: 'new-hash' },
      });
      // Token consumido (uso único).
      expect(mockRedis.del).toHaveBeenCalledWith('pwreset:valid-token');
      expect(result).toHaveProperty('message');
    });

    it('should throw 400 for an invalid/expired token', async () => {
      mockRedis.get.mockResolvedValue(null);

      await expect(
        authService.resetPassword({ token: 'bad', newPassword: 'newpass12345' })
      ).rejects.toBeInstanceOf(AppError);

      expect(mockedPrisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it('should revoke the refresh nonce in Redis with remaining TTL', async () => {
      const exp = Math.floor(Date.now() / 1000) + 3600; // +1h
      mockJwt.verify.mockReturnValue({
        type: 'refresh',
        nonce: 'abc123',
        exp,
      });

      await authService.logout('refresh-token');

      expect(mockRedis.set).toHaveBeenCalledTimes(1);
      const [key, value, ex, ttl] = mockRedis.set.mock.calls[0];
      expect(key).toBe('revoked:abc123');
      expect(value).toBe('1');
      expect(ex).toBe('EX');
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(3600);
    });

    it('should be a no-op for an invalid token (does not throw / does not write)', async () => {
      mockJwt.verify.mockImplementation(() => { throw new Error('invalid'); });

      await expect(authService.logout('garbage')).resolves.toBeUndefined();
      expect(mockRedis.set).not.toHaveBeenCalled();
    });

    it('should do nothing when no token is provided', async () => {
      await authService.logout(undefined);
      expect(mockJwt.verify).not.toHaveBeenCalled();
      expect(mockRedis.set).not.toHaveBeenCalled();
    });
  });

  describe('refresh (blacklist)', () => {
    it('should reject a refresh token whose nonce was revoked', async () => {
      mockJwt.verify.mockReturnValue({
        type: 'refresh',
        id: 'user-id',
        nonce: 'revoked-nonce',
      });
      mockRedis.get.mockResolvedValue('1'); // nonce está na blacklist

      await expect(authService.refresh('some-token')).rejects.toBeInstanceOf(AppError);

      expect(mockRedis.get).toHaveBeenCalledWith('revoked:revoked-nonce');
      expect(mockedPrisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('should allow a refresh token whose nonce is NOT revoked', async () => {
      mockJwt.verify.mockReturnValue({
        type: 'refresh',
        id: 'user-id',
        nonce: 'fresh-nonce',
      });
      mockRedis.get.mockResolvedValue(null); // não revogado
      mockedPrisma.user.findUnique.mockResolvedValue({
        id: 'user-id', tenant_id: 't1', role: 'BARBER', email: 'a@b.c',
      } as any);

      const result = await authService.refresh('some-token');

      expect(mockRedis.get).toHaveBeenCalledWith('revoked:fresh-nonce');
      expect(result).toHaveProperty('token', 'mock-token');
      expect(result).toHaveProperty('refreshToken', 'mock-token');
    });
  });
});
