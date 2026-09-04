import { prismaBase } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';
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

  /**
   * Liga ou desliga o agente de IA de uma barbearia, definindo quantas conversas
   * o plano dela inclui por mês. `0` desliga.
   *
   * É a plataforma que vende o add-on, então quem mexe aqui é SUPERADMIN — não a
   * dona da barbearia. Deixar a própria barbearia editar seria deixá-la escolher
   * o quanto consumir da conta de outra pessoa.
   */
  /**
   * Liga ou desliga o add-on de WhatsApp próprio.
   *
   * Desligar NÃO apaga a instância: ela continua no servidor e o token no banco,
   * então religar volta a funcionar sem novo pareamento. O efeito imediato é que
   * as mensagens voltam a sair pelo número do sistema, porque a leitura de
   * credencial confere esta flag a cada envio.
   */
  async setWhatsappAddon(tenantId: string, enabled: boolean) {
    const atualizados = await prismaBase.tenant.updateMany({
      where: { id: tenantId },
      data: { wa_addon_enabled: enabled },
    });
    if (atualizados.count === 0) throw new AppError('Barbearia não encontrada', 404);

    return { tenantId, wa_addon_enabled: enabled };
  }

  async setAiQuota(tenantId: string, quota: number) {
    const atualizados = await prismaBase.tenant.updateMany({
      where: { id: tenantId },
      data: { ai_monthly_quota: quota },
    });
    if (atualizados.count === 0) throw new AppError('Barbearia não encontrada', 404);

    return { tenantId, ai_monthly_quota: quota };
  }
}

export const adminService = new AdminService();
