import { Prisma } from "@prisma/client";
import { addMonths } from "date-fns";
import { asaasService } from "../../payments/services/asaas.service";
import { env } from "../../../config/env";
import { calculateSubscriptionPricing } from "../subscription-pricing";
import { AppError } from "../../../shared/errors/AppError";
import { pickDefined } from "../../../shared/utils/pick-defined";
import bcrypt from "bcryptjs";
import {
  ITenantRepository,
  tenantRepository,
  OwnerTenant,
} from "../repositories/tenant.repository";
import type {
  UpdateMyTenantInput,
  OnboardingInput,
} from "../schemas/tenant.schema";

// SEC (mass-assignment): allowlist EXPLÍCITA dos campos que o dono pode atualizar
// via PATCH /tenants/my. Qualquer chave fora destas listas é ignorada.
//  - TRUTHY_FIELDS: só aplicados se truthy ("" é IGNORADA — não apaga nome/tema).
//  - DEFINED_FIELDS: aplicados se !== undefined ("" / null É gravada — permite
//    limpar logo_url, políticas, credenciais MP, etc.).
const TENANT_TRUTHY_FIELDS = [
  "name",
  "slug",
  "theme_bg",
  "theme_card",
  "theme_text",
  "theme_title",
  "theme_button_bg",
  "theme_button_text",
  "theme_accent",
  "font_family",
] as const;

const TENANT_DEFINED_FIELDS = [
  "logo_url",
  "cancellation_policy_hours",
  "global_commission_rate",
  "privacy_policy_url",
  "terms_of_service_url",
  "site_preset",
  "address",
  "page_headline",
  "page_subheadline",
  "hero_layout",
  "hero_image_url",
  "hero_image_width",
  "show_stats",
  "show_team",
  "show_reviews",
  "stat_clients",
  "stat_rating",
  "stat_experience",
  "site_layout",
  "mp_access_token",
  "mp_user_id",
  "opening_time",
  "closing_time",
  "lunch_start",
  "lunch_end",
  "slot_interval_minutes",
] as const;

const BCRYPT_SALT_ROUNDS = 10;

/**
 * Promoção de lançamento: as primeiras barbearias entram sem cobrança e ganham
 * um período de cortesia. Passado o limite, o onboarding volta ao fluxo pago.
 */
const LAUNCH_FREE_TENANTS = 5;
const LAUNCH_FREE_MONTHS = 3;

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
      throw new AppError("Este slug já está em uso por outra barbearia.", 400);
    }

    // Cortesia de lançamento: as primeiras `LAUNCH_FREE_TENANTS` barbearias não
    // pagam nos primeiros `LAUNCH_FREE_MONTHS` meses.
    //
    // A contagem acontece fora da transação de criação, então duas inscrições
    // simultâneas na última vaga poderiam ganhar a cortesia. Aceitável aqui: o
    // custo é uma conta grátis a mais, e o volume de cadastro é humano.
    const trialEndsAt =
      (await this.repo.countTenants()) < LAUNCH_FREE_TENANTS
        ? addMonths(new Date(), LAUNCH_FREE_MONTHS)
        : null;

    // A mensalidade pertence à conta master da Growingman. Criar uma subconta
    // Asaas é outro processo regulatório e não faz parte deste formulário.
    //
    // Fora de produção `BILLING_ENABLED` vem desligada, então o onboarding local
    // não depende do Asaas: a conta é criada sem cobrança e `payment` volta null.
    const billingRequired = env.BILLING_ENABLED && trialEndsAt === null;
    const payment = billingRequired ? await this.generateSubscriptionInvoice(data) : null;

    const passwordHash = await bcrypt.hash(
      data.adminPassword,
      BCRYPT_SALT_ROUNDS,
    );

    let created;
    try {
      created = await this.repo.createTenantWithAdmin({
        tenantName: data.tenantName,
        tenantSlug: data.tenantSlug,
        adminName: data.adminName,
        adminEmail: data.adminEmail,
        adminPhonePlaceholder: data.adminCpfCnpj, // placeholder (sem campo de telefone ainda)
        adminPasswordHash: passwordHash,
        trialEndsAt,
      });
    } catch (error) {
      // Não mantém uma cobrança pendente se a gravação local falhar.
      if (payment) {
        await asaasService.deletePixPayment(payment.paymentId).catch(() => undefined);
      }
      throw error;
    }

    return {
      success: true,
      tenantId: created.tenantId,
      userId: created.userId,
      // Diz ao frontend se existe etapa de pagamento — sem isso ele não teria
      // como distinguir "cobrança dispensada" de "cobrança que falhou".
      billingRequired,
      // Presente só quando a barbearia pegou uma das vagas de lançamento.
      trialEndsAt: trialEndsAt ? trialEndsAt.toISOString() : null,
      trialMonths: trialEndsAt ? LAUNCH_FREE_MONTHS : null,
      payment,
    };
  }

  /** Fatura PIX da assinatura SaaS na conta Master. */
  private async generateSubscriptionInvoice(data: OnboardingInput) {
    const customer = await asaasService.createCustomer(
      data.adminName,
      "",
      data.adminEmail,
      data.adminCpfCnpj,
    );

    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + 3);

    // Barbearia recém-criada ainda não tem profissional: a primeira fatura é
    // a base. O adicional por profissional entra nas cobranças seguintes.
    const pricing = calculateSubscriptionPricing(0);

    const pixPayment = await asaasService.createPixPayment(
      customer.id,
      pricing.total,
      dueDate,
      `Assinatura Growingman Premium - ${data.tenantName}`,
    );

    try {
      const qrCode = await asaasService.getPixQrCode(pixPayment.id);

      return {
        paymentId: pixPayment.id,
        invoiceUrl: pixPayment.invoiceUrl,
        dueDate: dueDate.toISOString().split("T")[0],
        value: pricing.total,
        qrCodeBase64: qrCode.encodedImage,
        qrCodePayload: qrCode.payload,
      };
    } catch (error) {
      await asaasService.deletePixPayment(pixPayment.id).catch(() => undefined);
      throw error;
    }
  }

  async getBySlug(slug: string) {
    const tenant = await this.repo.findPublicBySlug(slug);
    if (!tenant) throw new AppError("Barbearia não encontrada ou inativa", 404);
    return tenant;
  }

  async getMyTenant(tenantId: string) {
    const tenant = await this.repo.findOwnerById(tenantId);
    if (!tenant) return null;
    return this.stripSecret(tenant);
  }

  /**
   * Mensalidade atual da barbearia, derivada do número de profissionais ativos.
   * Calculada na hora em vez de guardada em coluna: assim não existe o estado
   * intermediário de um preço gravado que envelheceu depois de alguém ativar ou
   * desativar um profissional.
   */
  async getSubscriptionPricing(tenantId: string) {
    const activeBarbers = await this.repo.countActiveBarbers(tenantId);
    return calculateSubscriptionPricing(activeBarbers);
  }

  async updateMyTenant(tenantId: string, data: UpdateMyTenantInput) {
    if (data.slug && (await this.repo.slugTakenByOther(data.slug, tenantId))) {
      throw new AppError("Este slug já está em uso por outra barbearia.", 409);
    }

    // Monta o data do update a partir das allowlists (mass-assignment safe).
    const source = data as Record<string, unknown>;
    const truthyPart: Record<string, unknown> = {};
    for (const key of TENANT_TRUTHY_FIELDS) {
      if (source[key]) truthyPart[key] = source[key];
    }
    const updateData = {
      ...truthyPart,
      ...pickDefined(
        source,
        TENANT_DEFINED_FIELDS as unknown as (keyof typeof source)[],
      ),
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
