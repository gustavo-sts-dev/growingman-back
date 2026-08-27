import { Prisma } from "@prisma/client";
import { addDays, addMonths } from "date-fns";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { asaasService } from "../../payments/services/asaas.service";
import { referralService } from "./referral.service";
import { REFERRED_DISCOUNT_AMOUNT } from "../referral-policy";
import { env } from "../../../config/env";
import { buildSubscriptionQuote } from "../subscription-pricing";
import { AppError } from "../../../shared/errors/AppError";
import { pickDefined } from "../../../shared/utils/pick-defined";
import { connectRedis } from "../../../config/redis-client";
import { emailService } from "../../../shared/services/email.service";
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
/** Quantas barbearias entram como piloto de lançamento. */
const LAUNCH_PILOT_TENANTS = 5;

/** Por quantos meses a piloto paga metade. */
const LAUNCH_PILOT_MONTHS = 3;

/** Abatimento da piloto, em percentual da mensalidade. */
const LAUNCH_PILOT_PERCENT = 50;

/** Prazo do primeiro vencimento de quem entra pagando. */
const FIRST_DUE_DAYS = 3;

// Redis key prefixes para o fluxo de verificação de e-mail no onboarding.
const PENDING_ONBOARDING_PREFIX = "pending-onboarding:";
const PENDING_ONBOARDING_EMAIL_PREFIX = "pending-onboarding-email:";
// TTL: 24 horas — tempo generoso para o dono não perder o link.
const PENDING_ONBOARDING_TTL_SECONDS = 24 * 60 * 60;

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
 * Shape do payload serializado no Redis enquanto o e-mail não é confirmado.
 * A senha NUNCA chega aqui em texto puro — só o hash bcrypt.
 */
interface PendingOnboardingPayload {
  adminName: string;
  adminEmail: string;
  adminPasswordHash: string;
  adminCpfCnpj: string;
  tenantName: string;
  tenantSlug: string;
  referralCode?: string;
}

/**
 * Regra de negócio de TENANTS. SRP: onboarding em duas etapas (verificação de
 * e-mail → criação de conta) e update seguro do próprio tenant
 * (allowlist anti-mass-assignment + derivação de mp_connected). Depende de
 * `ITenantRepository` (DIP); a atomicidade do onboarding vive no repositório.
 */
export class TenantService {
  constructor(private readonly repo: ITenantRepository = tenantRepository) {}

  /**
   * Passo 1 do onboarding: valida os dados, gera token, salva payload no Redis
   * e envia e-mail de verificação. O Tenant e o User NÃO são criados aqui —
   * só existirão após confirmOnboarding().
   */
  async initiateOnboarding(data: OnboardingInput) {
    if (await this.repo.slugExists(data.tenantSlug)) {
      throw new AppError("Este slug já está em uso por outra barbearia.", 400);
    }

    if (await this.repo.emailExists(data.adminEmail)) {
      throw new AppError("Este e-mail já está cadastrado na plataforma.", 400);
    }

    const redis = await connectRedis().catch(() => undefined);
    if (!redis) {
      // Redis indisponível: sem ele não há como custodiar os dados até a
      // confirmação. Falha explícita — melhor do que criar conta sem verificar.
      throw new AppError(
        "Serviço de cadastro temporariamente indisponível. Tente novamente em instantes.",
        503,
      );
    }

    // SEC: hash da senha ANTES de guardar no Redis. O plaintext nunca sai do
    // request atual — o que fica no Redis é o mesmo artefato que iria ao banco.
    const adminPasswordHash = await bcrypt.hash(data.adminPassword, BCRYPT_SALT_ROUNDS);

    // Se já houver um pedido pendente para este e-mail, invalida o token antigo
    // sobrescrevendo a chave. O link anterior para de funcionar automaticamente.
    const emailKey = `${PENDING_ONBOARDING_EMAIL_PREFIX}${data.adminEmail}`;
    const existingToken = await redis.get(emailKey);
    if (existingToken) {
      await redis.del(`${PENDING_ONBOARDING_PREFIX}${existingToken}`).catch(() => undefined);
    }

    const token = crypto.randomBytes(32).toString("hex");
    const payload: PendingOnboardingPayload = {
      adminName: data.adminName,
      adminEmail: data.adminEmail,
      adminPasswordHash,
      adminCpfCnpj: data.adminCpfCnpj,
      tenantName: data.tenantName,
      tenantSlug: data.tenantSlug,
      referralCode: data.referralCode,
    };

    // Duas chaves: a principal (token → payload) e o índice (email → token)
    // para localizar e invalidar pedidos anteriores do mesmo e-mail.
    await redis.set(
      `${PENDING_ONBOARDING_PREFIX}${token}`,
      JSON.stringify(payload),
      "EX",
      PENDING_ONBOARDING_TTL_SECONDS,
    );
    await redis.set(emailKey, token, "EX", PENDING_ONBOARDING_TTL_SECONDS);

    const link = `${env.FRONT_URL}/confirmar-cadastro?token=${token}`;

    const sent = await emailService.send({
      to: data.adminEmail,
      subject: "Confirme seu e-mail para concluir o cadastro — Growingman",
      html: emailService.buildVerificationEmailHtml(data.adminName, link),
      text: `Confirme seu e-mail para concluir o cadastro da barbearia "${data.tenantName}". Acesse: ${link} (válido por 24 horas).`,
    });

    // Em dev sem Resend, loga o link para teste manual sem travar o fluxo.
    if (!sent && env.NODE_ENV !== "production") {
      console.log(`[Onboarding][dev] Link de confirmação para ${data.adminEmail}: ${link}`);
    }

    return {
      message: "Verifique seu e-mail para concluir o cadastro.",
      emailSent: sent,
    };
  }

  /**
   * Passo 2 do onboarding: valida o token, cria Tenant + User e dispara o
   * billing (Asaas). O e-mail é considerado verificado ao concluir este passo.
   */
  async confirmOnboarding(token: string) {
    const redis = await connectRedis().catch(() => undefined);
    if (!redis) {
      throw new AppError("Serviço de cadastro temporariamente indisponível.", 503);
    }

    const tokenKey = `${PENDING_ONBOARDING_PREFIX}${token}`;
    const raw = await redis.get(tokenKey);
    if (!raw) {
      throw new AppError("Link inválido ou expirado. Solicite um novo cadastro.", 400);
    }

    const payload: PendingOnboardingPayload = JSON.parse(raw);

    // Re-verifica unicidade: nas 24h de janela alguém pode ter tomado o slug
    // ou e-mail. Melhor rejeitar aqui do que travar numa constraint do banco.
    if (await this.repo.slugExists(payload.tenantSlug)) {
      throw new AppError(
        "O slug escolhido foi ocupado por outra barbearia enquanto você aguardava. Inicie um novo cadastro com um slug diferente.",
        409,
      );
    }
    if (await this.repo.emailExists(payload.adminEmail)) {
      throw new AppError(
        "Este e-mail já foi cadastrado. Tente fazer login ou recuperar a senha.",
        409,
      );
    }

    // ── Lógica de billing ──────────────────────────────────────────────────
    //
    /*
      Piloto de lançamento: as primeiras `LAUNCH_PILOT_TENANTS` barbearias pagam
      METADE nos primeiros `LAUNCH_PILOT_MONTHS` meses.

      Antes eram três meses grátis, e isso mudava a natureza do cadastro: a
      assinatura nascia com o primeiro vencimento lá na frente e sem PIX na tela.
      Agora a piloto é cliente pagante desde o primeiro dia — só com desconto —
      então o fluxo dela é igual ao de qualquer outra, e `trial_ends_at` fica nulo.

      A contagem acontece fora da transação de criação, então duas inscrições
      simultâneas na última vaga poderiam ganhar o desconto. Aceitável: o custo é
      meia mensalidade a mais por três meses, e o volume de cadastro é humano.
    */
    const ehPiloto = (await this.repo.countTenants()) < LAUNCH_PILOT_TENANTS;

    // Fora de produção `BILLING_ENABLED` vem desligada, então o onboarding local
    // não depende do Asaas: a conta é criada sem cobrança e `payment` volta null.
    const billingRequired = env.BILLING_ENABLED;

    /*
      O código de indicação é conferido AQUI, antes de criar a assinatura.

      Quem entra indicado ganha um abatimento em reais, e ele só cumpre seu papel
      se estiver na PRIMEIRA fatura — é o incentivo para assinar. Como o valor da
      assinatura é fixado na criação no Asaas, saber disso depois obrigaria a
      refazer a cobrança. O vínculo em si só pode ser gravado após o tenant
      existir, então a validação e o registro ficam em momentos diferentes.
    */
    const temIndicacao = payload.referralCode
      ? await referralService.codigoValido(payload.referralCode).catch(() => false)
      : false;

    const payment = env.BILLING_ENABLED
      ? await this.generateSubscriptionInvoice(payload, {
          firstDueDate: addDays(new Date(), FIRST_DUE_DAYS),
          withPixNow: billingRequired,
          comBonusIndicacao: temIndicacao,
          // O desconto da piloto entra já na primeira fatura, como o de indicação.
          percentualPiloto: ehPiloto ? LAUNCH_PILOT_PERCENT : 0,
        })
      : null;

    // ── Criação atômica no banco ────────────────────────────────────────────
    let created;
    try {
      created = await this.repo.createTenantWithAdmin({
        tenantName: payload.tenantName,
        tenantSlug: payload.tenantSlug,
        adminName: payload.adminName,
        adminEmail: payload.adminEmail,
        adminPhonePlaceholder: payload.adminCpfCnpj,
        adminPasswordHash: payload.adminPasswordHash, // hash vem do Redis
        // Piloto não é mais período gratuito: ela paga, só que metade.
        trialEndsAt: null,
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
    if (payload.referralCode) {
      const vinculo = await referralService
        .registerReferral(payload.referralCode, created.tenantId)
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
          subscription_status: 'ACTIVE',
        });
      } catch (error) {
        console.error(
          '[Onboarding] Assinatura criada sem vínculo local. Reconciliar:',
          { tenantId: created.tenantId, subscriptionId: payment.subscriptionId, error },
        );
      }
    }

    /*
      Desconto da piloto.

      Gravado depois do tenant existir e antes de devolver a resposta. Reusa a
      mesma tabela de desconto da indicação: assim a varredura já o expira aos
      três meses e já reajusta a assinatura no Asaas, sem uma segunda cópia
      dessas regras.

      Falha aqui não derruba o cadastro — a barbearia foi criada e cobrada. O
      erro vai para o log com o id, que é como se reconcilia à mão.
    */
    if (ehPiloto) {
      await referralService
        .grantLaunchDiscount(created.tenantId, LAUNCH_PILOT_PERCENT, LAUNCH_PILOT_MONTHS)
        .catch((error: unknown) =>
          console.error('[Onboarding] Desconto de piloto não aplicado:', {
            tenantId: created.tenantId,
            error,
          }),
        );
    }

    // Limpa os tokens do Redis (uso único).
    await redis.del(tokenKey).catch(() => undefined);
    await redis
      .del(`${PENDING_ONBOARDING_EMAIL_PREFIX}${payload.adminEmail}`)
      .catch(() => undefined);

    return {
      success: true,
      tenantId: created.tenantId,
      userId: created.userId,
      // Diz ao frontend se existe etapa de pagamento — sem isso ele não teria
      // como distinguir "cobrança dispensada" de "cobrança que falhou".
      billingRequired,
      /**
       * Piloto de lançamento: paga metade nos primeiros meses.
       *
       * Substitui o antigo `trialEndsAt`/`trialMonths`, que dizia "não pague
       * até tal data". A piloto agora paga desde o começo, então o que a tela
       * precisa saber é o abatimento e por quanto tempo.
       */
      pilot: ehPiloto
        ? { percent: LAUNCH_PILOT_PERCENT, months: LAUNCH_PILOT_MONTHS }
        : null,
      payment,
    };
  }

  /**
   * Reenvia o e-mail de verificação para um cadastro pendente.
   * Responde sempre com mensagem genérica — não vaza se o e-mail tem pedido
   * pendente ou não.
   */
  async resendVerification(email: string) {
    const genericResponse = {
      message:
        "Se houver um cadastro pendente para este e-mail, reenviamos o link de confirmação.",
    };

    const redis = await connectRedis().catch(() => undefined);
    if (!redis) return genericResponse;

    const emailKey = `${PENDING_ONBOARDING_EMAIL_PREFIX}${email}`;
    const existingToken = await redis.get(emailKey);
    if (!existingToken) return genericResponse;

    const raw = await redis.get(`${PENDING_ONBOARDING_PREFIX}${existingToken}`);
    if (!raw) return genericResponse;

    const payload: PendingOnboardingPayload = JSON.parse(raw);

    // Gera novo token e invalida o anterior.
    const newToken = crypto.randomBytes(32).toString("hex");
    await redis.del(`${PENDING_ONBOARDING_PREFIX}${existingToken}`).catch(() => undefined);
    await redis.set(
      `${PENDING_ONBOARDING_PREFIX}${newToken}`,
      raw,
      "EX",
      PENDING_ONBOARDING_TTL_SECONDS,
    );
    await redis.set(emailKey, newToken, "EX", PENDING_ONBOARDING_TTL_SECONDS);

    const link = `${env.FRONT_URL}/confirmar-cadastro?token=${newToken}`;

    const sent = await emailService.send({
      to: payload.adminEmail,
      subject: "Confirme seu e-mail para concluir o cadastro — Growingman",
      html: emailService.buildVerificationEmailHtml(payload.adminName, link),
      text: `Confirme seu e-mail para concluir o cadastro da barbearia "${payload.tenantName}". Acesse: ${link} (válido por 24 horas).`,
    });

    if (!sent && env.NODE_ENV !== "production") {
      console.log(`[Onboarding][dev] Reenvio de link para ${payload.adminEmail}: ${link}`);
    }

    return genericResponse;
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
    data: Pick<PendingOnboardingPayload, "adminName" | "adminEmail" | "adminCpfCnpj" | "tenantName">,
    opts: {
      firstDueDate: Date;
      withPixNow: boolean;
      comBonusIndicacao?: boolean;
      percentualPiloto?: number;
    },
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
      percents: opts.percentualPiloto ? [opts.percentualPiloto] : [],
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
