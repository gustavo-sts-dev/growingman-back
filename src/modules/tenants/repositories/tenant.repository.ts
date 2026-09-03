import { Prisma } from '@prisma/client';
import { PERFIL_COBRAVEL } from '../../../shared/utils/barber-scope';
import { prisma, prismaBase } from '../../../shared/plugins/prisma';

// Select público (página do tenant) — sem campos sensíveis.
// Exportado para teste: remover um campo daqui não quebra compilação (o tipo
// PublicTenant só encolhe), então a página pública perderia o dado em silêncio.
export const PUBLIC_TENANT_SELECT = {
  id: true, name: true, slug: true,
  theme_bg: true, theme_card: true, theme_text: true, theme_title: true,
  theme_button_bg: true, theme_button_text: true, theme_accent: true,
  font_family: true, logo_url: true, site_preset: true, address: true,
  page_headline: true, page_subheadline: true, hero_layout: true,
  show_stats: true, show_team: true, show_reviews: true,
  stat_clients: true, stat_rating: true, stat_experience: true,
  site_layout: true,
  opening_time: true, closing_time: true, lunch_start: true, lunch_end: true,
  slot_interval_minutes: true,
  // Dias de funcionamento e sábado próprio. No select PÚBLICO junto com o resto
  // do expediente: horário de funcionamento é informação que a barbearia quer
  // que o cliente veja, e sem eles a página não tem como avisar que domingo está
  // fechado antes de o cliente escolher a data.
  open_weekdays: true,
  saturday_opening_time: true, saturday_closing_time: true,
  saturday_lunch_start: true, saturday_lunch_end: true,
  // LGPD Art. 9º: o titular tem que ser informado no momento da coleta. Estes
  // dois ficavam só no select do DONO, então o painel deixava preencher a
  // política e a página pública nunca recebia o valor — o aviso era impossível
  // de exibir mesmo com o campo cheio.
  privacy_policy_url: true, terms_of_service_url: true,
} as const;

// Select do dashboard do dono. Inclui mp_access_token só para derivar mp_connected
// (o serviço/controlador NUNCA devolve o token cru).
const OWNER_TENANT_SELECT = {
  ...PUBLIC_TENANT_SELECT,
  is_active: true,
  cancellation_policy_hours: true,
  global_commission_rate: true,
  mp_access_token: true, mp_user_id: true,
  // Situação da assinatura. Fica SÓ no select do dono: a página pública não
  // deve anunciar ao cliente final que a barbearia está inadimplente.
  //
  // `asaas_customer_id` / `asaas_subscription_id` ficam de fora de propósito —
  // são identificadores internos do gateway e não têm uso no painel.
  subscription_status: true, overdue_since: true, trial_ends_at: true,
} as const;

export type PublicTenant = Prisma.TenantGetPayload<{ select: typeof PUBLIC_TENANT_SELECT }>;
export type OwnerTenant = Prisma.TenantGetPayload<{ select: typeof OWNER_TENANT_SELECT }>;

export interface CreateTenantWithAdminParams {
  tenantName: string;
  tenantSlug: string;
  adminName: string;
  adminEmail: string;
  adminPhonePlaceholder: string;
  adminPasswordHash: string;
  /** Fim da cortesia de lançamento. `null` para quem entra pagando. */
  trialEndsAt?: Date | null;
}

/**
 * ABSTRAÇÃO de acesso a dados de TENANTS (DIP). O onboarding cria tenant + admin
 * atomicamente (createTenantWithAdmin encapsula o $transaction). O serviço mantém
 * a orquestração externa (Asaas/PIX) e a allowlist de update.
 */
export interface ITenantRepository {
  slugExists(slug: string): Promise<boolean>;
  slugTakenByOther(slug: string, excludeTenantId: string): Promise<boolean>;
  /** Total de barbearias já cadastradas — decide a cortesia de lançamento. */
  countTenants(): Promise<number>;
  /** Profissionais ativos da barbearia — entram no cálculo da mensalidade. */
  countActiveBarbers(tenantId: string): Promise<number>;
  /** Verifica se o e-mail já está vinculado a algum User (qualquer role). */
  emailExists(email: string): Promise<boolean>;
  createTenantWithAdmin(params: CreateTenantWithAdminParams): Promise<{ tenantId: string; userId: string }>;
  findPublicBySlug(slug: string): Promise<PublicTenant | null>;
  findOwnerById(tenantId: string): Promise<OwnerTenant | null>;
  update(tenantId: string, data: Prisma.TenantUpdateInput): Promise<OwnerTenant>;
}

export class PrismaTenantRepository implements ITenantRepository {
  async slugExists(slug: string): Promise<boolean> {
    return (await prisma.tenant.findUnique({ where: { slug }, select: { id: true } })) !== null;
  }

  async slugTakenByOther(slug: string, excludeTenantId: string): Promise<boolean> {
    return (
      (await prisma.tenant.findFirst({
        where: { slug, NOT: { id: excludeTenantId } },
        select: { id: true },
      })) !== null
    );
  }

  async countTenants(): Promise<number> {
    return prisma.tenant.count();
  }

  async countActiveBarbers(tenantId: string): Promise<number> {
    return prisma.barberProfile.count({ where: { tenant_id: tenantId, ...PERFIL_COBRAVEL } });
  }

  // Unicidade de email é GLOBAL (o login busca só por email): a checagem tem
  // de enxergar todos os tenants, por isso `prismaBase`.
  async emailExists(email: string): Promise<boolean> {
    return (await prismaBase.user.findFirst({ where: { email }, select: { id: true } })) !== null;
  }

  async createTenantWithAdmin(params: CreateTenantWithAdminParams) {
    return prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: {
          name: params.tenantName,
          slug: params.tenantSlug,
          plan_tier: 'PRO',
          trial_ends_at: params.trialEndsAt ?? null,
        },
      });

      const user = await tx.user.create({
        data: {
          tenant_id: tenant.id,
          role: 'TENANT_ADMIN',
          name: params.adminName,
          email: params.adminEmail,
          phone: params.adminPhonePlaceholder,
          password_hash: params.adminPasswordHash,
          // LGPD: o dono aceita os TERMOS ao contratar — isso é execução de
          // contrato (Art. 7º, V), não consentimento do Art. 7º, I. Quando a
          // tela de onboarding passar a registrar o aceite dos termos, ele vai
          // para um campo próprio, não para cá.
        },
      });

      return { tenantId: tenant.id, userId: user.id };
    });
  }

  async findPublicBySlug(slug: string): Promise<PublicTenant | null> {
    return prisma.tenant.findUnique({ where: { slug, is_active: true }, select: PUBLIC_TENANT_SELECT });
  }

  async findOwnerById(tenantId: string): Promise<OwnerTenant | null> {
    return prisma.tenant.findUnique({ where: { id: tenantId }, select: OWNER_TENANT_SELECT });
  }

  async update(tenantId: string, data: Prisma.TenantUpdateInput): Promise<OwnerTenant> {
    return prisma.tenant.update({ where: { id: tenantId }, data, select: OWNER_TENANT_SELECT });
  }
}

export const tenantRepository = new PrismaTenantRepository();
