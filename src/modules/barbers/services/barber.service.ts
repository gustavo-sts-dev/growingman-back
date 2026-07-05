import { Prisma } from '@prisma/client';
import { prisma } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';
import * as bcrypt from 'bcryptjs';
import type {
  CreateBarberInput,
  UpdateBarberInput,
  BarberFilterInput,
} from '../schemas/barber.schema';

/**
 * Regras de negócio de BARBEIROS/PROFISSIONAIS.
 *
 * Importante (integridade financeira / LGPD):
 * - Um barbeiro com histórico de agendamentos ou comissões NÃO pode ser deletado
 *   fisicamente. Por isso o delete faz soft-delete (is_active = false) quando há
 *   histórico, preservando relatórios e auditoria.
 */
export class BarberService {
  async getAll(tenantId: string, filters: BarberFilterInput = {} as BarberFilterInput) {
    const where: Prisma.UserWhereInput = {
      tenant_id: tenantId,
      role: 'BARBER',
    };

    if (filters.isActive !== undefined) {
      where.barber_profile = {
        is_active: filters.isActive,
      };
    }

    if (filters.search) {
      where.name = { contains: filters.search, mode: 'insensitive' };
    }

    const users = await prisma.user.findMany({
      where,
      include: {
        barber_profile: true,
      },
      orderBy: [{ name: 'asc' }],
      take: filters.limit,
      skip: (filters.page - 1) * filters.limit,
    });

    // Fallback: se o barbeiro não tem comissão definida, usa a global do tenant.
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { global_commission_rate: true },
    });
    const globalRate = tenant ? Number(tenant.global_commission_rate) : 0;

    return users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      phone: u.phone,
      isActive: u.barber_profile?.is_active ?? false,
      commissionPercentage: u.barber_profile?.default_commission_rate ?? globalRate,
      asaasWalletId: u.barber_profile?.asaas_wallet_id ?? null,
    }));
  }

  async getById(id: string, tenantId: string) {
    const user = await prisma.user.findFirst({
      where: {
        id,
        tenant_id: tenantId,
        role: 'BARBER',
      },
      include: {
        barber_profile: true,
      },
    });

    if (!user) throw new AppError('Barbeiro não encontrado', 404);

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { global_commission_rate: true },
    });
    const globalRate = tenant ? Number(tenant.global_commission_rate) : 0;

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      isActive: user.barber_profile?.is_active ?? false,
      commissionPercentage: user.barber_profile?.default_commission_rate ?? globalRate,
      asaasWalletId: user.barber_profile?.asaas_wallet_id ?? null,
    };
  }

  /**
   * Estatísticas de desempenho de um barbeiro (para o painel do admin).
   * Agrega sobre os BookingItems do profile do barbeiro no período.
   */
  async getStats(barberUserId: string, tenantId: string, startDate?: string, endDate?: string) {
    const profile = await prisma.barberProfile.findFirst({
      where: { user_id: barberUserId, tenant_id: tenantId },
      select: { id: true, default_commission_rate: true },
    });

    if (!profile) throw new AppError('Barbeiro não encontrado', 404);

    const bookingWhere: any = {
      barber_profile_id: profile.id,
      tenant_id: tenantId,
    };

    if (startDate || endDate) {
      bookingWhere.booking = { start_time: {} };
      if (startDate) bookingWhere.booking.start_time.gte = new Date(`${startDate}T00:00:00.000Z`);
      if (endDate) bookingWhere.booking.start_time.lte = new Date(`${endDate}T23:59:59.999Z`);
    }

    const items = await prisma.bookingItem.findMany({
      where: bookingWhere,
      include: { booking: { select: { status: true } } },
    });

    let totalBookings = 0;
    let completedBookings = 0;
    let cancelledBookings = 0;
    let noShowBookings = 0;
    let totalRevenue = 0;
    let estimatedCommission = 0;

    for (const item of items) {
      const status = item.booking?.status;
      totalBookings += 1;
      if (status === 'COMPLETED') {
        completedBookings += 1;
        const price = Number(item.price_charged ?? 0);
        const rate = Number(item.commission_rate_applied ?? profile.default_commission_rate ?? 0);
        totalRevenue += price;
        estimatedCommission += price * (rate / 100);
      } else if (status === 'CANCELLED') {
        cancelledBookings += 1;
      } else if (status === 'NO_SHOW') {
        noShowBookings += 1;
      }
    }

    return {
      totalBookings,
      completedBookings,
      cancelledBookings,
      noShowBookings,
      totalRevenue,
      commissionRate: Number(profile.default_commission_rate ?? 0),
      estimatedCommission,
    };
  }

  async create(tenantId: string, data: CreateBarberInput) {
    // Verifica se o e-mail já está em uso no tenant.
    const existing = await prisma.user.findFirst({
      where: { email: data.email, tenant_id: tenantId },
      select: { id: true },
    });
    if (existing) throw new AppError('E-mail já está em uso', 409);

    const passwordHash = await bcrypt.hash(data.password, 10);

    // Se não especificou comissão, usa a global do tenant.
    let commissionRate = data.commissionPercentage;
    if (commissionRate === undefined) {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { global_commission_rate: true },
      });
      if (tenant) commissionRate = Number(tenant.global_commission_rate);
    }

    return prisma.user.create({
      data: {
        tenant_id: tenantId,
        role: 'BARBER',
        name: data.fullName,
        email: data.email,
        phone: data.phone,
        password_hash: passwordHash,
        lgpd_consent_at: new Date(), // Barbeiro criado pelo admin já tem consentimento implícito
        barber_profile: {
          create: {
            tenant_id: tenantId,
            ...(commissionRate !== undefined && { default_commission_rate: commissionRate }),
            ...(data.asaasWalletId && { asaas_wallet_id: data.asaasWalletId }),
          },
        },
      },
      include: {
        barber_profile: true,
      },
    });
  }

  async update(id: string, tenantId: string, data: UpdateBarberInput) {
    const user = await prisma.user.findFirst({
      where: { id, tenant_id: tenantId, role: 'BARBER' },
      select: { id: true, email: true },
    });

    if (!user) throw new AppError('Barbeiro não encontrado', 404);

    // Verifica se o novo e-mail já está em uso por outro usuário.
    if (data.email && data.email !== user.email) {
      const existing = await prisma.user.findFirst({
        where: { email: data.email, tenant_id: tenantId, id: { not: id } },
        select: { id: true },
      });
      if (existing) throw new AppError('E-mail já está em uso', 409);
    }

    const updateData: Prisma.UserUpdateInput = {};
    if (data.fullName !== undefined) updateData.name = data.fullName;
    if (data.email !== undefined) updateData.email = data.email;
    if (data.phone !== undefined) updateData.phone = data.phone;

    if (data.password) {
      updateData.password_hash = await bcrypt.hash(data.password, 10);
    }

    const profileData: Prisma.BarberProfileUpdateInput = {};
    if (data.isActive !== undefined) profileData.is_active = data.isActive;
    if (data.commissionPercentage !== undefined) {
      profileData.default_commission_rate = data.commissionPercentage;
    }
    if (data.asaasWalletId !== undefined) profileData.asaas_wallet_id = data.asaasWalletId;

    return prisma.user.update({
      where: { id },
      data: {
        ...updateData,
        ...(Object.keys(profileData).length > 0 && {
          barber_profile: {
            upsert: {
              create: {
                tenant_id: tenantId,
                ...profileData,
              } as any,
              update: profileData,
            },
          },
        }),
      },
      include: {
        barber_profile: true,
      },
    });
  }

  /**
   * Remove um barbeiro. Se ele já tem histórico de agendamentos ou comissões,
   * faz soft-delete (desativa) para não quebrar relatórios financeiros/auditoria.
   * Retorna a estratégia aplicada para o controller decidir o status HTTP.
   */
  async delete(id: string, tenantId: string): Promise<{ softDeleted: boolean }> {
    const user = await prisma.user.findFirst({
      where: { id, tenant_id: tenantId, role: 'BARBER' },
      select: { id: true },
    });

    if (!user) throw new AppError('Barbeiro não encontrado', 404);

    // Verifica se há histórico de agendamentos ou comissões.
    // Nota: barber_profile_id no Booking aponta para BarberProfile.id, não User.id.
    // Precisamos buscar o BarberProfile.id do usuário primeiro.
    const profile = await prisma.barberProfile.findFirst({
      where: { user_id: id, tenant_id: tenantId },
      select: { id: true },
    });

    const profileId = profile?.id;

    const [bookingItemCount, commissionCount] = await Promise.all([
      profileId
        ? prisma.bookingItem.count({
            where: { barber_profile_id: profileId, tenant_id: tenantId },
          })
        : Promise.resolve(0),
      profileId
        ? prisma.commissionLedger.count({
            where: { barber_profile_id: profileId, tenant_id: tenantId },
          })
        : Promise.resolve(0),
    ]);

    if (bookingItemCount > 0 || commissionCount > 0) {
      // Soft-delete: desativa o barbeiro.
      await prisma.barberProfile.updateMany({
        where: { user_id: id, tenant_id: tenantId },
        data: { is_active: false },
      });
      return { softDeleted: true };
    }

    // Sem histórico: pode deletar fisicamente.
    await prisma.barberProfile.deleteMany({
      where: { user_id: id },
    });

    await prisma.user.delete({
      where: { id },
    });

    return { softDeleted: false };
  }
}

export const barberService = new BarberService();
