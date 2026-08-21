import { User } from '@prisma/client';
import { prisma } from '../../../shared/plugins/prisma';

/**
 * ABSTRAÇÃO de acesso a dados de USUÁRIOS para o módulo de auth (DIP). Só dados —
 * Redis (OTP/reset/revogação), JWT, bcrypt e mensageria ficam no serviço, que os
 * orquestra. Isola o auth do Prisma para facilitar teste e troca de fonte.
 */
export interface IUserRepository {
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  countByRole(role: 'TENANT_ADMIN' | 'BARBER' | 'CLIENT' | 'RECEPTIONIST' | 'SUPERADMIN'): Promise<number>;
  updatePasswordHash(id: string, passwordHash: string): Promise<void>;
  findClientByPhone(tenantId: string, phone: string): Promise<User | null>;
  createClient(tenantId: string, name: string, phone: string): Promise<User>;
}

export class PrismaUserRepository implements IUserRepository {
  async findByEmail(email: string): Promise<User | null> {
    return prisma.user.findFirst({ where: { email } });
  }

  async findById(id: string): Promise<User | null> {
    return prisma.user.findUnique({ where: { id } });
  }

  async countByRole(role: 'TENANT_ADMIN' | 'BARBER' | 'CLIENT' | 'RECEPTIONIST' | 'SUPERADMIN'): Promise<number> {
    return prisma.user.count({ where: { role } });
  }

  async updatePasswordHash(id: string, passwordHash: string): Promise<void> {
    await prisma.user.update({ where: { id }, data: { password_hash: passwordHash } });
  }

  async findClientByPhone(tenantId: string, phone: string): Promise<User | null> {
    return prisma.user.findFirst({ where: { tenant_id: tenantId, role: 'CLIENT', phone } });
  }

  async createClient(tenantId: string, name: string, phone: string): Promise<User> {
    return prisma.user.create({
      // LGPD: sem `lgpd_consent_at`. O cliente não foi perguntado nada aqui, e
      // carimbar a data registraria um consentimento inexistente. A base legal
      // do atendimento é execução de contrato (Art. 7º, V), que dispensa
      // consentimento; o campo só é preenchido se ele aceitar contato promocional.
      data: { tenant_id: tenantId, role: 'CLIENT', name, phone },
    });
  }
}

export const userRepository = new PrismaUserRepository();
