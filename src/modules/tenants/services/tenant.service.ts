import { Prisma } from '@prisma/client';
import { asaasService } from '../../payments/services/asaas.service';
import { AppError } from '../../../shared/errors/AppError';
import { pickDefined } from '../../../shared/utils/pick-defined';
import bcrypt from 'bcryptjs';
import { ITenantRepository, tenantRepository, OwnerTenant } from '../repositories/tenant.repository';
import type { UpdateMyTenantInput, OnboardingInput } from '../schemas/tenant.schema';

// SEC (mass-assignment): allowlist EXPLÍCITA dos campos que o dono pode atualizar
// via PATCH /tenants/my. Qualquer chave fora destas listas é ignorada.
//  - TRUTHY_FIELDS: só aplicados se truthy ("" é IGNORADA — não apaga nome/tema).
//  - DEFINED_FIELDS: aplicados se !== undefined ("" / null É gravada — permite
//    limpar logo_url, políticas, credenciais MP, etc.).
const TENANT_TRUTHY_FIELDS = [
  'name', 'slug',
  'theme_bg', 'theme_card', 'theme_text', 'theme_title',
  'theme_button_bg', 'theme_button_text', 'theme_accent', 'font_family',
] as const;

const TENANT_DEFINED_FIELDS = [
  'logo_url', 'cancellation_policy_hours', 'global_commission_rate',
  'privacy_policy_url', 'terms_of_service_url', 'site_preset', 'address',
  'page_headline', 'page_subheadline', 'hero_layout', 'hero_image_url',
  'show_stats', 'show_team', 'show_reviews',
  'stat_clients', 'stat_rating', 'stat_experience',
  'mp_access_token', 'mp_user_id',
  'opening_time', 'closing_time', 'lunch_start', 'lunch_end', 'slot_interval_minutes',
] as const;

const BCRYPT_SALT_ROUNDS = 10;
const SAAS_SUBSCRIPTION_PRICE = 299.0;

/**
 * Regra de negócio de TENANTS. SRP: onboarding (checagem de slug, criação da
 * subconta/PIX no Asaas, hash da senha) e update seguro do próprio tenant
 * (allowlist anti-mass-assignment + derivação de mp_connected). Depende de
 * `ITenantRepository` (DIP); a atomicidade do onboarding vive no repositório.
 */
export class TenantService {
  constructor(private readonly repo: ITenantRepository = tenantRepository) {}

  async onboardSaaS(data: OnboardingInput) {
    if (await this.repo.slugExists(data.tenantSlug)) {
      throw new AppError('Este slug já está em uso por outra barbearia.', 400);
    }

    // Subconta Asaas (white-label). Falha em sandbox (ex.: CPF inválido) não
    // impede o onboarding — em produção deveria ser um erro.
    let asaasWalletId: string | null = null;
    try {
      const subaccount = await asaasService.createTenantSubaccount(
        data.tenantName,
        data.adminCpfCnpj,
        data.adminEmail,
      );
      asaasWalletId = subaccount.walletId;
    } catch (err: any) {
      console.warn(`[Asaas] Falha ao criar subconta: ${err.message}. Ignorando em ambiente dev.`);
    }

    const passwordHash = await bcrypt.hash(data.adminPassword, BCRYPT_SALT_ROUNDS);

    const { tenantId, userId } = await this.repo.createTenantWithAdmin({
      tenantName: data.tenantName,
      tenantSlug: data.tenantSlug,
      asaasWalletId,
      adminName: data.adminName,
      adminEmail: data.adminEmail,
      adminPhonePlaceholder: data.adminCpfCnpj, // placeholder (sem campo de telefone ainda)
      adminPasswordHash: passwordHash,
    });

    const payment = await this.generateSubscriptionInvoice(data);

    return { success: true, tenantId, userId, payment };
  }

  /** Fatura PIX da assinatura SaaS na conta Master. Falha não bloqueia o onboarding. */
  private async generateSubscriptionInvoice(data: OnboardingInput) {
    try {
      const customer = await asaasService.createCustomer(
        data.adminName,
        '00000000000',
        data.adminEmail,
        data.adminCpfCnpj,
      );

      const dueDate = new Date();
      dueDate.setDate(dueDate.getDate() + 3);

      const pixPayment = await asaasService.createPixPayment(
        customer.id,
        SAAS_SUBSCRIPTION_PRICE,
        dueDate,
        `Assinatura Icon Premium - ${data.tenantName}`,
        undefined,
      );

      const qrCode = await asaasService.getPixQrCode(pixPayment.id);

      return {
        paymentId: pixPayment.id,
        invoiceUrl: pixPayment.invoiceUrl,
        qrCodeBase64: qrCode.encodedImage,
        qrCodePayload: qrCode.payload,
      };
    } catch (err: any) {
      console.warn(`[Asaas] Falha ao gerar pagamento da assinatura: ${err.message}`);
      return null;
    }
  }

  async getBySlug(slug: string) {
    const tenant = await this.repo.findPublicBySlug(slug);
    if (!tenant) throw new AppError('Barbearia não encontrada ou inativa', 404);
    return tenant;
  }

  async getMyTenant(tenantId: string) {
    const tenant = await this.repo.findOwnerById(tenantId);
    if (!tenant) return null;
    return this.stripSecret(tenant);
  }

  async updateMyTenant(tenantId: string, data: UpdateMyTenantInput) {
    if (data.slug && (await this.repo.slugTakenByOther(data.slug, tenantId))) {
      throw new AppError('Este slug já está em uso por outra barbearia.', 409);
    }

    // Monta o data do update a partir das allowlists (mass-assignment safe).
    const source = data as Record<string, unknown>;
    const truthyPart: Record<string, unknown> = {};
    for (const key of TENANT_TRUTHY_FIELDS) {
      if (source[key]) truthyPart[key] = source[key];
    }
    const updateData = {
      ...truthyPart,
      ...pickDefined(source, TENANT_DEFINED_FIELDS as unknown as (keyof typeof source)[]),
    } as Prisma.TenantUpdateInput;

    const updated = await this.repo.update(tenantId, updateData);
    return this.stripSecret(updated);
  }

  /** Deriva mp_connected e remove o token cru do payload de resposta. */
  private stripSecret(tenant: OwnerTenant) {
    const { mp_access_token, ...safe } = tenant;
    return { ...safe, mp_connected: Boolean(mp_access_token) };
  }
}

export const tenantService = new TenantService();
