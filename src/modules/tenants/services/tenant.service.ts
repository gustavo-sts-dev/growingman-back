import { Prisma } from "@prisma/client";
import { addDays, addMonths } from "date-fns";
import { asaasService } from "../../payments/services/asaas.service";
import { referralService } from "./referral.service";
import { REFERRED_DISCOUNT_AMOUNT } from "../referral-policy";
import { env } from "../../../config/env";
import { buildSubscriptionQuote, calculateSubscriptionPricing } from "../subscription-pricing";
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
  // Dias de funcionamento e expediente próprio de sábado. Ficam na lista de
  // DEFINIDOS, e não na de truthy: `null` é valor legítimo nos campos de sábado
  // ("volta a seguir o expediente geral") e a lista truthy o descartaria — a
  // tela salvaria e nada mudaria.
  "open_weekdays",
  "saturday_opening_time",
  "saturday_closing_time",
  "saturday_lunch_start",
  "saturday_lunch_end",
] as const;

const BCRYPT_SALT_ROUNDS = 10;

/**
 * Promoção de lançamento: as primeiras barbearias entram sem cobrança e ganham
 * um período de cortesia. Passado o limite, o onboarding volta ao fluxo pago.
 */
const LAUNCH_FREE_TENANTS = 5;
const LAUNCH_FREE_MONTHS = 3;

/** Prazo do primeiro vencimento de quem entra pagando. */
const FIRST_DUE_DAYS = 3;

/**
 * Data no formato AAAA-MM-DD no fuso de Brasília.
 *
 * `toISOString()` devolve UTC: depois das 21h no Brasil o vencimento exibido
 * saltaria um dia à frente do que foi combinado com o Asaas.
 */
function toYmd(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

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
    //
    // A ASSINATURA é criada também para quem ganhou a cortesia — só que com o
    // primeiro vencimento no FIM do trial. O Asaas segura a cobrança até lá
    // sozinho, e no dia ela entra pela mesma esteira de webhook das demais.
    //
    // A alternativa era não criar nada agora e ter uma rotina que, três meses
    // depois, saísse caçando trials vencidos para abrir assinatura. Isso exigiria
    // reter o CPF do dono para usá-lo no futuro e criaria um caminho que roda uma
    // única vez por barbearia, meses após o cadastro — ou seja, o tipo de código
    // que só se descobre quebrado quando a cobrança não sai.
    const billingRequired = env.BILLING_ENABLED && trialEndsAt === null;

    /*
      O código de indicação é conferido AQUI, antes de criar a assinatura.

      Quem entra indicado ganha um abatimento em reais, e ele só cumpre seu papel
      se estiver na PRIMEIRA fatura — é o incentivo para assinar. Como o valor da
      assinatura é fixado na criação no Asaas, saber disso depois obrigaria a
      refazer a cobrança. O vínculo em si só pode ser gravado após o tenant
      existir, então a validação e o registro ficam em momentos diferentes.
    */
    const temIndicacao = data.referralCode
      ? await referralService.codigoValido(data.referralCode).catch(() => false)
      : false;

    const payment = env.BILLING_ENABLED
      ? await this.generateSubscriptionInvoice(data, {
          // Sem cortesia, o primeiro vencimento é em 3 dias.
          firstDueDate: trialEndsAt ?? addDays(new Date(), FIRST_DUE_DAYS),
          // Só quem paga agora precisa do PIX na tela.
          withPixNow: billingRequired,
          comBonusIndicacao: temIndicacao,
        })
      : null;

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

    // Vínculo da indicação, se veio código. AINDA não gera desconto: o direito
    // nasce quando esta barbearia pagar a primeira mensalidade. Premiar no
    // cadastro tornaria o programa autofinanciado por contas fantasma.
    //
    // Código inválido não derruba o cadastro — a barbearia foi criada e cobrada;
    // recusar tudo por causa de um código digitado errado seria desproporcional.
    if (data.referralCode) {
      const vinculo = await referralService
        .registerReferral(data.referralCode, created.tenantId)
        .catch(() => null);

      if (!vinculo) {
        console.warn('[Onboarding] Código de indicação não aplicado:', {
          tenantId: created.tenantId,
        });
      }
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
          // Quem está na cortesia não é ACTIVE: ainda não pagou nada. Vira ACTIVE
          // quando a primeira cobrança for quitada, pelo webhook.
          subscription_status: trialEndsAt ? 'TRIAL' : 'ACTIVE',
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
  private async generateSubscriptionInvoice(
    data: OnboardingInput,
    opts: { firstDueDate: Date; withPixNow: boolean; comBonusIndicacao?: boolean },
  ) {
    const customer = await asaasService.createCustomer(
      data.adminName,
      "",
      data.adminEmail,
      data.adminCpfCnpj,
    );

    // Barbearia recém-criada ainda não tem profissional: a primeira cobrança é
    // a base. O adicional entra via `subscriptionService.syncValue` à medida que
    // profissionais são cadastrados — inclusive durante a cortesia, de modo que
    // no fim do trial a cobrança já sai pelo tamanho real da barbearia.
    // Barbearia recém-criada não tem profissional: o bruto é a base. O bônus de
    // quem entrou indicado já entra aqui, para valer na primeira fatura.
    const pricing = buildSubscriptionQuote(0, {
      percents: [],
      amounts: opts.comBonusIndicacao ? [REFERRED_DISCOUNT_AMOUNT] : [],
    });

    const subscription = await asaasService.createSubscription({
      customerId: customer.id,
      value: pricing.total,
      nextDueDate: opts.firstDueDate,
      description: `Assinatura Growingman Premium - ${data.tenantName}`,
    });

    const base = {
      customerId: customer.id,
      subscriptionId: subscription.id,
      dueDate: toYmd(opts.firstDueDate),
      value: pricing.total,
    };

    // Na cortesia não há nada a pagar hoje: buscar QR de uma cobrança que vence
    // daqui a três meses só adicionaria duas chamadas de rede e um jeito a mais
    // de o cadastro falhar.
    if (!opts.withPixNow) return base;

    try {
      // Criar a assinatura já emite a primeira cobrança, mas a resposta não traz
      // os dados dela. A tela de cadastro precisa do PIX agora, então busca.
      const [firstCharge] = await asaasService.listSubscriptionPayments(subscription.id);
      if (!firstCharge) {
        throw new AppError("O Asaas não gerou a primeira cobrança da assinatura.", 502);
      }

      const qrCode = await asaasService.getPixQrCode(firstCharge.id);

      return {
        ...base,
        paymentId: firstCharge.id,
        invoiceUrl: firstCharge.invoiceUrl,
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
  /**
   * Mensalidade exibida no painel.
   *
   * Delega para o mesmo cálculo que alimenta a cobrança no Asaas. Antes isto
   * chamava `calculateSubscriptionPricing` direto e, com a chegada dos descontos
   * de indicação, passaria a mostrar o valor CHEIO para quem paga com desconto —
   * a divergência entre a tela e a fatura que o módulo de preço existe para
   * evitar.
   */
  async getSubscriptionPricing(tenantId: string) {
    const [activeBarbers, descontos] = await Promise.all([
      this.repo.countActiveBarbers(tenantId),
      referralService.activeDiscounts(tenantId),
    ]);
    return buildSubscriptionQuote(activeBarbers, descontos);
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
