import { applyReferralDiscount, type DescontosAtivos } from './referral-policy';

/**
 * Política de preço da assinatura SaaS.
 *
 * O valor não é fixo: cada barbearia paga uma base mais um adicional por
 * profissional ativo. Isolado aqui porque o mesmo cálculo é usado no onboarding
 * (fatura inicial) e na consulta do plano pelo painel — duplicar a fórmula é
 * como preços divergem entre a tela e a cobrança.
 */

/** Mensalidade mínima, já com uma barbearia sem nenhum profissional cadastrado. */
export const SUBSCRIPTION_BASE_PRICE = 70.0;

/** Acréscimo por profissional ativo. */
export const SUBSCRIPTION_PRICE_PER_BARBER = 15.0;

export interface SubscriptionPricing {
  basePrice: number;
  pricePerBarber: number;
  activeBarbers: number;
  total: number;
}

/**
 * Só profissionais ATIVOS entram na conta: desativar alguém precisa reduzir a
 * mensalidade, senão a barbearia paga por quem não atende mais.
 */
export function calculateSubscriptionPricing(activeBarbers: number): SubscriptionPricing {
  const barbers = Math.max(0, Math.trunc(activeBarbers));

  return {
    basePrice: SUBSCRIPTION_BASE_PRICE,
    pricePerBarber: SUBSCRIPTION_PRICE_PER_BARBER,
    activeBarbers: barbers,
    // Arredondado a 2 casas: o valor vira dinheiro na cobrança do Asaas e
    // ponto flutuante acumula resto (ex.: 0.1 + 0.2).
    total: Number((SUBSCRIPTION_BASE_PRICE + SUBSCRIPTION_PRICE_PER_BARBER * barbers).toFixed(2)),
  };
}

export interface SubscriptionQuote extends SubscriptionPricing {
  /** Valor antes dos descontos de indicação. */
  subtotal: number;
  discountPercent: number;
  discountValue: number;
}

/**
 * A conta completa da mensalidade: profissionais ativos definem o bruto, os
 * descontos de indicação abatem em cima.
 *
 * Recebe os números prontos em vez de ir buscá-los. É o que permite que a
 * cobrança (que lê via `prismaBase`, fora de requisição) e o painel (que lê via
 * repositório injetado) usem a MESMA fórmula sem que um imponha ao outro o seu
 * jeito de acessar o banco. Duas fórmulas é como o valor da tela e o valor da
 * fatura divergem.
 */
export function buildSubscriptionQuote(
  activeBarbers: number,
  descontos: DescontosAtivos | number[],
): SubscriptionQuote {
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
