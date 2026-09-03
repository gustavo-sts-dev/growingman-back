import { User } from '@prisma/client';
import { prisma, prismaBase } from '../../../shared/plugins/prisma';

/**
 * ABSTRAÇÃO de acesso a dados de USUÁRIOS para o módulo de auth (DIP). Só dados —
 * Redis (OTP/reset/revogação), JWT, bcrypt e mensageria ficam no serviço, que os
 * orquestra. Isola o auth do Prisma para facilitar teste e troca de fonte.
 *
 * ESCOPO DE TENANT: os métodos de IDENTIDADE abaixo usam `prismaBase` de
 * propósito. Eles rodam ANTES de existir tenant — o login descobre o tenant a
 * partir do usuário, não o contrário — então não há contexto para filtrar, e o
 * client estendido (que exige escopo) recusaria a query. A chave de busca é
 * sempre um segredo verificado no servidor (email+senha, JWT assinado, token de
 * reset no Redis), nunca um id vindo cru do cliente.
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
  /** Login e recuperação de senha: global por definição (o email é a chave). */
  async findByEmail(email: string): Promise<User | null> {
    return prismaBase.user.findFirst({ where: { email } });
  }

  /** `id` vem sempre de token assinado (refresh/sessão/reset), nunca do corpo. */
  async findById(id: string): Promise<User | null> {
    return prismaBase.user.findUnique({ where: { id } });
  }

  /** Bootstrap da instalação ("já existe algum admin?"): pergunta global. */
  async countByRole(role: 'TENANT_ADMIN' | 'BARBER' | 'CLIENT' | 'RECEPTIONIST' | 'SUPERADMIN'): Promise<number> {
    return prismaBase.user.count({ where: { role } });
  }

  /** Troca/reset de senha: o id já foi validado pelo token de quem pediu. */
  async updatePasswordHash(id: string, passwordHash: string): Promise<void> {
    await prismaBase.user.update({ where: { id }, data: { password_hash: passwordHash } });
  }

  // --- Daqui para baixo o tenant é conhecido: client estendido, escopo aplicado. ---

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
