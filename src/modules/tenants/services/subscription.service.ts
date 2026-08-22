import { SubscriptionStatus } from '@prisma/client';
import { prismaBase } from '../../../shared/plugins/prisma';
import { asaasService } from '../../payments/services/asaas.service';
import { calculateSubscriptionPricing } from '../subscription-pricing';
import { applyReferralDiscount } from '../referral-policy';
import { referralService } from './referral.service';
import { env } from '../../../config/env';

/**
 * Ciclo de vida da assinatura recorrente da barbearia.
 *
 * O Asaas gera as cobranças mensais sozinho — aqui não há faturamento, só
 * reação: criar a assinatura, manter o valor certo e mover a situação conforme
 * os webhooks de cobrança chegam.
 *
 * Usa `prismaBase` (sem escopo de tenant) porque roda fora de requisição — em
 * webhook e em rotina agendada não existe `tenantStorage`. Todo acesso filtra
 * `tenant_id`/`id` explicitamente.
 */

/**
 * Dias de tolerância entre o vencimento e o corte da página pública.
 *
 * Três dias cobrem a compensação bancária: PIX é imediato, mas quem paga no
 * último dia por outro meio pode ter a baixa registrada depois. Cortar antes
 * disso derruba barbearia que já pagou.
 */
export const GRACE_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

export class SubscriptionService {
  /**
   * Preço que a barbearia deve pagar HOJE.
   *
   * Único lugar do sistema que responde "quanto esta barbearia paga": profissionais
   * ativos definem o bruto, descontos de indicação abatem em cima. Tudo que cobra
   * ou exibe mensalidade passa por aqui — duas fórmulas seria como o valor da
   * tela e o valor da fatura divergem.
   */
  async currentPriceFor(tenantId: string): Promise<number> {
    const [activeBarbers, descontos] = await Promise.all([
      prismaBase.barberProfile.count({
        where: { tenant_id: tenantId, is_active: true },
      }),
      referralService.activeDiscountPercents(tenantId),
    ]);

    const bruto = calculateSubscriptionPricing(activeBarbers).total;
    return applyReferralDiscount(bruto, descontos).total;
  }

  /** Mesma conta, aberta para exibição no painel. */
  async priceBreakdownFor(tenantId: string) {
    const [activeBarbers, descontos] = await Promise.all([
      prismaBase.barberProfile.count({
        where: { tenant_id: tenantId, is_active: true },
      }),
      referralService.activeDiscountPercents(tenantId),
    ]);

    const pricing = calculateSubscriptionPricing(activeBarbers);
    const comDesconto = applyReferralDiscount(pricing.total, descontos);

    return {
      ...pricing,
      subtotal: pricing.total,
      discountPercent: comDesconto.discountPercent,
      discountValue: comDesconto.discountValue,
      total: comDesconto.total,
    };
  }

  /**
   * Cria cliente e assinatura no Asaas para uma barbearia que ainda não tem.
   *
   * Idempotente pelo `asaas_subscription_id`: chamar duas vezes não gera duas
   * assinaturas — o que significaria cobrar a barbearia em dobro.
   */
  async createForTenant(params: {
    tenantId: string;
    ownerName: string;
    ownerEmail: string;
    ownerCpfCnpj: string;
    /** Primeira cobrança. Para quem sai da cortesia, é o fim dela. */
    firstDueDate: Date;
  }): Promise<{ subscriptionId: string } | null> {
    if (!env.BILLING_ENABLED) return null;

    const tenant = await prismaBase.tenant.findUnique({
      where: { id: params.tenantId },
      select: { id: true, name: true, asaas_customer_id: true, asaas_subscription_id: true },
    });
    if (!tenant) return null;
    if (tenant.asaas_subscription_id) {
      return { subscriptionId: tenant.asaas_subscription_id };
    }

    const customerId =
      tenant.asaas_customer_id ??
      (
        await asaasService.createCustomer(
          params.ownerName,
          '',
          params.ownerEmail,
          params.ownerCpfCnpj,
        )
      ).id;

    const value = await this.currentPriceFor(params.tenantId);

    const subscription = await asaasService.createSubscription({
      customerId,
      value,
      nextDueDate: params.firstDueDate,
      description: `Growingman — assinatura ${tenant.name}`,
    });

    await prismaBase.tenant.update({
      where: { id: params.tenantId },
      data: {
        asaas_customer_id: customerId,
        asaas_subscription_id: subscription.id,
        subscription_status: SubscriptionStatus.ACTIVE,
        overdue_since: null,
      },
    });

    return { subscriptionId: subscription.id };
  }

  /**
   * Recalcula o preço e empurra para o Asaas.
   *
   * Chamado sempre que algo que compõe a mensalidade muda — hoje, ativar ou
   * desativar profissional. Sem isto a barbearia contrata o terceiro barbeiro e
   * segue pagando por um, em silêncio, porque nada compara os dois valores.
   *
   * Falha do gateway NÃO derruba a operação que a originou: desativar um
   * barbeiro não pode falhar porque o Asaas estava fora. O erro é registrado e
   * a próxima sincronização corrige.
   */
  async syncValue(
    tenantId: string,
    log?: { warn: (obj: unknown, msg?: string) => void },
  ): Promise<void> {
    const tenant = await prismaBase.tenant.findUnique({
      where: { id: tenantId },
      select: { asaas_subscription_id: true },
    });
    if (!tenant?.asaas_subscription_id) return;

    const value = await this.currentPriceFor(tenantId);

    try {
      await asaasService.updateSubscriptionValue(tenant.asaas_subscription_id, value);
    } catch (err) {
      // Sem logger injetado cai no console — o que não pode acontecer é sumir:
      // uma falha silenciosa aqui cobra a barbearia pelo valor errado por meses.
      const warn = log?.warn ?? ((obj: unknown, msg?: string) => console.warn(msg, obj));
      warn(
        { tenantId, value, err: (err as Error).message },
        'Falha ao atualizar o valor da assinatura no Asaas.',
      );
    }
  }

  /**
   * Cobrança venceu sem pagamento.
   *
   * Só marca o início da carência na PRIMEIRA vez: reprocessar o mesmo webhook
   * (o Asaas reenvia) não pode empurrar o prazo para frente indefinidamente e
   * deixar a barbearia inadimplente para sempre sem nunca ser suspensa.
   */
  async markOverdue(tenantId: string): Promise<void> {
    const tenant = await prismaBase.tenant.findUnique({
      where: { id: tenantId },
      select: { subscription_status: true, overdue_since: true },
    });
    if (!tenant) return;
    if (tenant.subscription_status === SubscriptionStatus.SUSPENDED) return;

    await prismaBase.tenant.update({
      where: { id: tenantId },
      data: {
        subscription_status: SubscriptionStatus.OVERDUE,
        overdue_since: tenant.overdue_since ?? new Date(),
      },
    });
  }

  /**
   * Pagamento confirmado: volta ao normal e devolve a página pública ao ar.
   *
   * `is_active` só é religado se a suspensão foi NOSSA. Uma barbearia desativada
   * à mão (por decisão da plataforma) não deve voltar sozinha só porque pagou.
   */
  async markPaid(tenantId: string): Promise<void> {
    const tenant = await prismaBase.tenant.findUnique({
      where: { id: tenantId },
      select: { subscription_status: true },
    });
    if (!tenant) return;

    const estavaSuspensaPorNos =
      tenant.subscription_status === SubscriptionStatus.SUSPENDED;

    await prismaBase.tenant.update({
      where: { id: tenantId },
      data: {
        subscription_status: SubscriptionStatus.ACTIVE,
        overdue_since: null,
        ...(estavaSuspensaPorNos ? { is_active: true } : {}),
      },
    });

    // Se esta barbearia entrou por indicação, quem a indicou ganha o desconto
    // AGORA — no primeiro pagamento confirmado, não no cadastro. Premiar no
    // cadastro tornaria o programa autofinanciado por contas fantasma.
    //
    // `confirmReferral` é idempotente por `confirmed_at`, então chamar em todo
    // pagamento (o webhook repete) não gera desconto novo a cada mês.
    await this.confirmarIndicacao(tenantId);
  }

  /**
   * Concede o desconto a quem indicou este tenant e reajusta a mensalidade DELE.
   *
   * Falhas são registradas e engolidas de propósito: o pagamento da barbearia já
   * foi confirmado acima, e um erro no programa de indicação não pode fazer o
   * webhook devolver 500 e o Asaas reprocessar um pagamento que já está certo.
   */
  private async confirmarIndicacao(referredTenantId: string): Promise<void> {
    try {
      const referral = await prismaBase.referral.findUnique({
        where: { referred_tenant_id: referredTenantId },
        select: { referrer_tenant_id: true, confirmed_at: true },
      });
      if (!referral || referral.confirmed_at) return;

      await referralService.confirmReferral(referredTenantId);
      // O indicador passa a pagar menos a partir da próxima cobrança.
      await this.syncValue(referral.referrer_tenant_id);
    } catch (err) {
      console.warn('[Indicação] Falha ao conceder desconto:', {
        referredTenantId,
        err: (err as Error).message,
      });
    }
  }

  /**
   * Suspende quem passou da carência. Rodada periodicamente.
   *
   * Suspender = tirar a página pública do ar (`is_active = false`). O painel
   * continua acessível de propósito: o dono precisa entrar para pagar, e cortar
   * o acesso transformaria toda inadimplência em chamado de suporte.
   */
  async suspendExpired(now: Date = new Date()): Promise<string[]> {
    const limite = new Date(now.getTime() - GRACE_DAYS * DAY_MS);

    const vencidas = await prismaBase.tenant.findMany({
      where: {
        subscription_status: SubscriptionStatus.OVERDUE,
        overdue_since: { lte: limite },
      },
      select: { id: true },
    });

    if (vencidas.length === 0) return [];

    const ids = vencidas.map((t) => t.id);
    await prismaBase.tenant.updateMany({
      where: { id: { in: ids } },
      data: { subscription_status: SubscriptionStatus.SUSPENDED, is_active: false },
    });

    return ids;
  }
}

export const subscriptionService = new SubscriptionService();
