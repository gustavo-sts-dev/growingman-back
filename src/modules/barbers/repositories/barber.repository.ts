import { Prisma } from '@prisma/client';
import { EH_BARBEIRO } from '../../../shared/utils/barber-scope';
import { prisma } from '../../../shared/plugins/prisma';

// Campos do BarberProfile que compõem o DTO público. NUNCA inclui password_hash.
const BARBER_PROFILE_SELECT = {
  is_active: true,
  default_commission_rate: true,
  avatar_url: true,
} as const;

const BARBER_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
  barber_profile: { select: BARBER_PROFILE_SELECT },
} as const;

/**
 * Forma segura de um barbeiro retornada pelo repositório: User (campos públicos)
 * + o subconjunto do BarberProfile. Sem password_hash por construção.
 */
export type BarberWithProfile = Prisma.UserGetPayload<{ select: typeof BARBER_SELECT }>;

export interface BarberListFilters {
  isActive?: boolean;
  search?: string;
  page: number;
  limit: number;
}

export interface CreateBarberData {
  tenantId: string;
  name: string;
  email: string;
  phone: string;
  passwordHash: string;
  commissionRate?: number;
  avatarUrl?: string | null;
}

export interface UpdateBarberData {
  name?: string;
  email?: string;
  phone?: string;
  passwordHash?: string;
  isActive?: boolean;
  commissionRate?: number;
  avatarUrl?: string | null;
}

/** Colunas de um BookingItem necessárias para o cálculo de estatísticas. */
export interface BarberStatItem {
  price_charged: Prisma.Decimal | number | null;
  commission_rate_applied: Prisma.Decimal | number | null;
  status: string | null;
}

/**
 * ABSTRAÇÃO de acesso a dados de BARBEIROS (DIP). A camada de serviço depende
 * desta interface, nunca do Prisma. Métodos falam a linguagem do domínio
 * (barbeiro, comissão global, uso/histórico), não de ORM.
 */
export interface IBarberRepository {
  findMany(tenantId: string, filters: BarberListFilters): Promise<BarberWithProfile[]>;
  findById(id: string, tenantId: string): Promise<BarberWithProfile | null>;
  /** true se o e-mail já pertence a algum usuário do tenant (opcionalmente excluindo um id). */
  emailInUse(tenantId: string, email: string, excludeId?: string): Promise<boolean>;
  create(data: CreateBarberData): Promise<BarberWithProfile>;
  update(id: string, tenantId: string, data: UpdateBarberData): Promise<BarberWithProfile>;
  /** Comissão global do tenant (fallback quando o barbeiro não define a sua). */
  getGlobalCommissionRate(tenantId: string): Promise<number>;
  /**
   * Profile do barbeiro para estatísticas. `null` = barbeiro/profile inexistente
   * (o serviço traduz em 404). `commissionRate` pode ser null (sem taxa própria).
   */
  getProfileForStats(barberUserId: string, tenantId: string): Promise<{ commissionRate: number | null } | null>;
  /** Itens (com status do booking) para as estatísticas, no período opcional. */
  findStatItems(barberUserId: string, tenantId: string, startDate?: string, endDate?: string): Promise<BarberStatItem[]>;
  /** Nº de agendamentos + comissões do barbeiro (decide soft vs hard delete). */
  countHistory(barberUserId: string, tenantId: string): Promise<number>;
  deactivate(barberUserId: string, tenantId: string): Promise<void>;
  /** Hard-delete atômico do profile + user. */
  hardDelete(barberUserId: string): Promise<void>;
  /** true se o usuário é o DONO da barbearia (TENANT_ADMIN). */
  isTenantAdmin(userId: string, tenantId: string): Promise<boolean>;
  /**
   * Dá perfil de barbeiro a um usuário que JÁ existe — o caminho do dono que
   * passa a atender. Diferente de `create`, que nasce um usuário novo.
   */
  createProfileFor(data: { userId: string; tenantId: string; commissionRate?: number }): Promise<BarberWithProfile>;
  /** Remove SÓ o perfil, preservando a conta. Caminho obrigatório para o dono. */
  deleteProfileOnly(userId: string, tenantId: string): Promise<void>;
}

export class PrismaBarberRepository implements IBarberRepository {
  async findMany(tenantId: string, filters: BarberListFilters): Promise<BarberWithProfile[]> {
    const where: Prisma.UserWhereInput = { tenant_id: tenantId, ...EH_BARBEIRO };
    if (filters.isActive !== undefined) where.barber_profile = { is_active: filters.isActive };
    if (filters.search) where.name = { contains: filters.search, mode: 'insensitive' };

    return prisma.user.findMany({
      where,
      select: BARBER_SELECT,
      orderBy: [{ name: 'asc' }],
      take: filters.limit,
      skip: (filters.page - 1) * filters.limit,
    });
  }

  async findById(id: string, tenantId: string): Promise<BarberWithProfile | null> {
    return prisma.user.findFirst({
      where: { id, tenant_id: tenantId, ...EH_BARBEIRO },
      select: BARBER_SELECT,
    });
  }

  async emailInUse(tenantId: string, email: string, excludeId?: string): Promise<boolean> {
    const existing = await prisma.user.findFirst({
      where: { email, tenant_id: tenantId, ...(excludeId ? { id: { not: excludeId } } : {}) },
      select: { id: true },
    });
    return existing !== null;
  }

  async create(data: CreateBarberData): Promise<BarberWithProfile> {
    return prisma.user.create({
      data: {
        tenant_id: data.tenantId,
        role: 'BARBER',
        name: data.name,
        email: data.email,
        phone: data.phone,
        password_hash: data.passwordHash,
        // LGPD: o barbeiro é cadastrado PELO DONO, não por ele mesmo — não há
        // consentimento a registrar aqui. A base é execução de contrato de
        // trabalho/prestação de serviço entre ele e a barbearia.
        barber_profile: {
          create: {
            tenant_id: data.tenantId,
            ...(data.commissionRate !== undefined && { default_commission_rate: data.commissionRate }),
            ...(data.avatarUrl !== undefined && { avatar_url: data.avatarUrl }),
          },
        },
      },
      select: BARBER_SELECT,
    });
  }

  async update(id: string, tenantId: string, data: UpdateBarberData): Promise<BarberWithProfile> {
    const userData: Prisma.UserUpdateInput = {};
    if (data.name !== undefined) userData.name = data.name;
    if (data.email !== undefined) userData.email = data.email;
    if (data.phone !== undefined) userData.phone = data.phone;
    if (data.passwordHash !== undefined) userData.password_hash = data.passwordHash;

    const profileData: Prisma.BarberProfileUpdateInput = {};
    if (data.isActive !== undefined) profileData.is_active = data.isActive;
    if (data.commissionRate !== undefined) profileData.default_commission_rate = data.commissionRate;
    if (data.avatarUrl !== undefined) profileData.avatar_url = data.avatarUrl;

    return prisma.user.update({
      where: { id },
      data: {
        ...userData,
        ...(Object.keys(profileData).length > 0 && {
          barber_profile: {
            upsert: {
              create: {
                tenant_id: tenantId,
                ...profileData,
              } as Prisma.BarberProfileCreateWithoutUserInput,
              update: profileData,
            },
          },
        }),
      },
      select: BARBER_SELECT,
    });
  }

  async getGlobalCommissionRate(tenantId: string): Promise<number> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { global_commission_rate: true },
    });
    return tenant ? Number(tenant.global_commission_rate) : 0;
  }

  async getProfileForStats(
    barberUserId: string,
    tenantId: string,
  ): Promise<{ commissionRate: number | null } | null> {
    const profile = await prisma.barberProfile.findFirst({
      where: { user_id: barberUserId, tenant_id: tenantId },
      select: { default_commission_rate: true },
    });
    if (!profile) return null;
    return {
      commissionRate:
        profile.default_commission_rate === null ? null : Number(profile.default_commission_rate),
    };
  }

  async findStatItems(
    barberUserId: string,
    tenantId: string,
    startDate?: string,
    endDate?: string,
  ): Promise<BarberStatItem[]> {
    const profile = await prisma.barberProfile.findFirst({
      where: { user_id: barberUserId, tenant_id: tenantId },
      select: { id: true },
    });
    if (!profile) return [];

    const where: Prisma.BookingItemWhereInput = {
      barber_profile_id: profile.id,
      tenant_id: tenantId,
    };
    if (startDate || endDate) {
      const startTime: Prisma.DateTimeFilter = {};
      if (startDate) startTime.gte = new Date(`${startDate}T00:00:00.000Z`);
      if (endDate) startTime.lte = new Date(`${endDate}T23:59:59.999Z`);
      where.booking = { start_time: startTime };
    }

    const items = await prisma.bookingItem.findMany({
      where,
      select: {
        price_charged: true,
        commission_rate_applied: true,
        booking: { select: { status: true } },
      },
    });

    return items.map((i) => ({
      price_charged: i.price_charged,
      commission_rate_applied: i.commission_rate_applied,
      status: i.booking?.status ?? null,
    }));
  }

  async countHistory(barberUserId: string, tenantId: string): Promise<number> {
    const profile = await prisma.barberProfile.findFirst({
      where: { user_id: barberUserId, tenant_id: tenantId },
      select: { id: true },
    });
    if (!profile) return 0;

    const [bookingItems, commissions] = await Promise.all([
      prisma.bookingItem.count({ where: { barber_profile_id: profile.id, tenant_id: tenantId } }),
      prisma.commissionLedger.count({ where: { barber_profile_id: profile.id, tenant_id: tenantId } }),
    ]);
    return bookingItems + commissions;
  }

  async deactivate(barberUserId: string, tenantId: string): Promise<void> {
    await prisma.barberProfile.updateMany({
      where: { user_id: barberUserId, tenant_id: tenantId },
      data: { is_active: false },
    });
  }

  async hardDelete(barberUserId: string): Promise<void> {
    await prisma.$transaction([
      prisma.barberProfile.deleteMany({ where: { user_id: barberUserId } }),
      prisma.user.delete({ where: { id: barberUserId } }),
    ]);
  }

  async isTenantAdmin(userId: string, tenantId: string): Promise<boolean> {
    const dono = await prisma.user.findFirst({
      where: { id: userId, tenant_id: tenantId, role: 'TENANT_ADMIN' },
      select: { id: true },
    });
    return dono !== null;
  }

  async createProfileFor(data: {
    userId: string;
    tenantId: string;
    commissionRate?: number;
  }): Promise<BarberWithProfile> {
    // Cria o perfil pendurado no usuário existente e já devolve no formato da
    // lista. Nada de senha, e-mail ou papel muda: quem era dono segue dono.
    return prisma.user.update({
      where: { id: data.userId },
      data: {
        barber_profile: {
          create: {
            tenant_id: data.tenantId,
            ...(data.commissionRate !== undefined && {
              default_commission_rate: data.commissionRate,
            }),
          },
        },
      },
      select: BARBER_SELECT,
    });
  }

  async deleteProfileOnly(userId: string, tenantId: string): Promise<void> {
    await prisma.barberProfile.deleteMany({
      where: { user_id: userId, tenant_id: tenantId },
    });
  }
}

export const barberRepository = new PrismaBarberRepository();
