import { adminRepository, AdminRepository, TenantUsage } from '../repositories/admin.repository';
import { calculateSubscriptionPricing } from '../../tenants/subscription-pricing';

/** Barbearia em cortesia não entra na receita recorrente. */
function isInTrial(trialEndsAt: Date | null, now: Date): boolean {
  return trialEndsAt !== null && trialEndsAt.getTime() > now.getTime();
}

export class AdminService {
  constructor(private readonly repo: AdminRepository = adminRepository) {}

  /**
   * Números da plataforma para a visão geral do painel interno.
   *
   * A receita recorrente é derivada da mesma função que gera a cobrança
   * (`calculateSubscriptionPricing`), e não de uma fórmula reescrita aqui —
   * senão o valor exibido e o valor cobrado divergem na primeira mudança de
   * política de preço.
   */
  async getOverview() {
    const now = new Date();

    const [counts, bookingsByStatus, tenants] = await Promise.all([
      this.repo.getPlatformCounts(),
      this.repo.getBookingsByStatus(),
      this.repo.listTenantsWithUsage(),
    ]);

    const billable = tenants.filter(
      (tenant) => tenant.isActive && !isInTrial(tenant.trialEndsAt, now),
    );

    const monthlyRecurringRevenue = Number(
      billable
        .reduce((sum, tenant) => sum + calculateSubscriptionPricing(tenant.activeBarbers).total, 0)
        .toFixed(2),
    );

    return {
      tenants: {
        total: counts.tenantsTotal,
        active: counts.tenantsActive,
        inTrial: tenants.filter((t) => isInTrial(t.trialEndsAt, now)).length,
        newLast30Days: counts.tenantsNewLast30Days,
      },
      barbers: { active: counts.barbersActive },
      customers: { total: counts.customersTotal },
      bookings: {
        total: counts.bookingsTotal,
        last30Days: counts.bookingsLast30Days,
        byStatus: bookingsByStatus,
      },
      revenue: {
        monthlyRecurringRevenue,
        billableTenants: billable.length,
      },
      generatedAt: now.toISOString(),
    };
  }

  /** Uma linha por barbearia, com a mensalidade que ela gera. */
  async listTenants() {
    const now = new Date();
    const tenants = await this.repo.listTenantsWithUsage();

    return tenants.map((tenant: TenantUsage) => {
      const inTrial = isInTrial(tenant.trialEndsAt, now);
      const pricing = calculateSubscriptionPricing(tenant.activeBarbers);

      return {
        ...tenant,
        trialEndsAt: tenant.trialEndsAt?.toISOString() ?? null,
        createdAt: tenant.createdAt.toISOString(),
        inTrial,
        // Em cortesia a mensalidade calculada existe, mas ainda não é cobrada.
        monthlyPrice: pricing.total,
        billedNow: tenant.isActive && !inTrial,
      };
    });
  }
}

export const adminService = new AdminService();
