import { prismaBase } from '../../../shared/plugins/prisma';

/**
 * Acesso a dados do painel da plataforma (visão de TODAS as barbearias).
 *
 * ATENÇÃO: usa `prismaBase`, não `prisma`. O client estendido injeta
 * `tenant_id` automaticamente em toda query a partir do AsyncLocalStorage —
 * é ele que garante o isolamento entre barbearias no app normal. Aqui a
 * consulta é deliberadamente cross-tenant, então o isolamento precisa ser
 * substituído por outra barreira: o guard de SUPERADMIN nas rotas.
 *
 * Nenhum método deste arquivo deve ser exposto sem esse guard.
 */

export interface TenantUsage {
  id: string;
  name: string;
  slug: string;
  isActive: boolean;
  trialEndsAt: Date | null;
  createdAt: Date;
  activeBarbers: number;
  customers: number;
  bookings: number;
}

export interface PlatformCounts {
  tenantsTotal: number;
  tenantsActive: number;
  tenantsNewLast30Days: number;
  barbersActive: number;
  customersTotal: number;
  bookingsTotal: number;
  bookingsLast30Days: number;
}

function thirtyDaysAgo(): Date {
  const date = new Date();
  date.setDate(date.getDate() - 30);
  return date;
}

export class AdminRepository {
  /** Contagens escalares da plataforma inteira. */
  async getPlatformCounts(): Promise<PlatformCounts> {
    const since = thirtyDaysAgo();

    const [
      tenantsTotal,
      tenantsActive,
      tenantsNewLast30Days,
      barbersActive,
      customersTotal,
      bookingsTotal,
      bookingsLast30Days,
    ] = await Promise.all([
      prismaBase.tenant.count(),
      prismaBase.tenant.count({ where: { is_active: true } }),
      prismaBase.tenant.count({ where: { created_at: { gte: since } } }),
      prismaBase.barberProfile.count({ where: { is_active: true } }),
      prismaBase.user.count({ where: { role: 'CLIENT' } }),
      prismaBase.booking.count(),
      prismaBase.booking.count({ where: { created_at: { gte: since } } }),
    ]);

    return {
      tenantsTotal,
      tenantsActive,
      tenantsNewLast30Days,
      barbersActive,
      customersTotal,
      bookingsTotal,
      bookingsLast30Days,
    };
  }

  /** Distribuição de agendamentos por status (saúde da operação). */
  async getBookingsByStatus(): Promise<Record<string, number>> {
    const rows = await prismaBase.booking.groupBy({
      by: ['status'],
      _count: { _all: true },
    });

    return Object.fromEntries(rows.map((row) => [row.status, row._count._all]));
  }

  /**
   * Uma linha por barbearia, com o uso que define a mensalidade.
   *
   * Traz todas de uma vez porque o volume é de dezenas — se a base crescer para
   * milhares, isto precisa de paginação e de agregação no banco em vez de em JS.
   */
  async listTenantsWithUsage(): Promise<TenantUsage[]> {
    const tenants = await prismaBase.tenant.findMany({
      orderBy: { created_at: 'desc' },
      select: {
        id: true,
        name: true,
        slug: true,
        is_active: true,
        trial_ends_at: true,
        created_at: true,
        _count: {
          select: {
            barber_profiles: { where: { is_active: true } },
            bookings: true,
            users: { where: { role: 'CLIENT' } },
          },
        },
      },
    });

    return tenants.map((tenant) => ({
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      isActive: tenant.is_active,
      trialEndsAt: tenant.trial_ends_at,
      createdAt: tenant.created_at,
      activeBarbers: tenant._count.barber_profiles,
      customers: tenant._count.users,
      bookings: tenant._count.bookings,
    }));
  }
}

export const adminRepository = new AdminRepository();
