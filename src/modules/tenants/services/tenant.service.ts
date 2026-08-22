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
      // Uma assinatura órfã é pior que uma fatura órfã: ela cobra de novo todo mês.
      if (payment) {
        await asaasService.deleteSubscription(payment.subscriptionId).catch(() => undefined);
      }
      throw error;
    }

    // Gravação fora da transação de criação: os ids só existem depois que o Asaas
    // responde, e a transação nasceu antes disso. Se este update falhar, a
    // barbearia fica com a assinatura ativa no gateway mas sem vínculo local —
    // por isso o id também vai para o log, que é como se reconcilia à mão.
    if (payment) {
      try {
        await this.repo.update(created.tenantId, {
          asaas_customer_id: payment.customerId,
          asaas_subscription_id: payment.subscriptionId,
          subscription_status: 'ACTIVE',
        });
      } catch (error) {
        console.error(
          '[Onboarding] Assinatura criada sem vínculo local. Reconciliar:',
          { tenantId: created.tenantId, subscriptionId: payment.subscriptionId, error },
        );
      }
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

  /**
   * Assinatura recorrente do SaaS na conta Master.
   *
   * Antes isto gerava UMA fatura avulsa: a barbearia pagava o primeiro mês e
   * nunca mais era cobrada, e nada no sistema sabia dizer quem estava em dia.
   * Agora cria uma assinatura mensal — o Asaas passa a emitir as cobranças
   * sozinho e nos avisa por webhook quando vencem ou são pagas.
   */
  private async generateSubscriptionInvoice(data: OnboardingInput) {
    const customer = await asaasService.createCustomer(
      data.adminName,
      "",
      data.adminEmail,
      data.adminCpfCnpj,
    );

    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + 3);

    // Barbearia recém-criada ainda não tem profissional: a primeira cobrança é
    // a base. O adicional entra via `subscriptionService.syncValue` à medida que
    // profissionais são cadastrados.
    const pricing = calculateSubscriptionPricing(0);

    const subscription = await asaasService.createSubscription({
      customerId: customer.id,
      value: pricing.total,
      nextDueDate: dueDate,
      description: `Assinatura Growingman Premium - ${data.tenantName}`,
    });

    try {
      // Criar a assinatura já emite a primeira cobrança, mas a resposta não traz
      // os dados dela. A tela de cadastro precisa do PIX agora, então busca.
      const [firstCharge] = await asaasService.listSubscriptionPayments(subscription.id);
      if (!firstCharge) {
        throw new AppError("O Asaas não gerou a primeira cobrança da assinatura.", 502);
      }

      const qrCode = await asaasService.getPixQrCode(firstCharge.id);

      return {
        customerId: customer.id,
        subscriptionId: subscription.id,
        paymentId: firstCharge.id,
        invoiceUrl: firstCharge.invoiceUrl,
        dueDate: dueDate.toISOString().split("T")[0],
        value: pricing.total,
        qrCodeBase64: qrCode.encodedImage,
        qrCodePayload: qrCode.payload,
      };
    } catch (error) {
      // Sem os dados do PIX o cadastro não pode seguir; deixar a assinatura viva
      // cobraria mensalmente alguém que nunca terminou de se cadastrar.
      await asaasService.deleteSubscription(subscription.id).catch(() => undefined);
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
