/**
 * Política do programa de indicação.
 *
 * Lógica pura, sem banco e sem gateway: são as regras que definem quanto
 * desconto vale, quantos cabem ao mesmo tempo e quando o prazo corre. Isolada
 * aqui porque o mesmo cálculo aparece na cobrança do Asaas, na tela do dono e
 * na varredura de expiração — e preço que diverge entre a tela e a fatura é o
 * tipo de bug que o cliente descobre antes de nós.
 */

/** Desconto concedido por cada barbearia indicada. */
export const REFERRAL_DISCOUNT_PERCENT = 10;

/**
 * Quantos descontos podem valer ao mesmo tempo.
 *
 * Cinco × 10% = 50%, o teto do programa. Os excedentes NÃO são perdidos: ficam
 * em fila e entram conforme os ativos expiram.
 */
export const MAX_SIMULTANEOUS_DISCOUNTS = 5;

/** Teto absoluto, derivado — não é um número solto que possa divergir. */
export const MAX_DISCOUNT_PERCENT = REFERRAL_DISCOUNT_PERCENT * MAX_SIMULTANEOUS_DISCOUNTS;

/** Duração de cada desconto, contada a partir da ATIVAÇÃO. */
export const REFERRAL_DISCOUNT_MONTHS = 3;

/**
 * Aplica os descontos ativos sobre a mensalidade.
 *
 * Incide sobre o TOTAL (base + profissionais), não só sobre a base: quem indica
 * cinco barbearias esperou pagar metade da conta, não metade de uma parcela dela.
 *
 * O teto é aplicado sobre a SOMA antes de virar dinheiro. Confiar apenas em que
 * "nunca haverá mais de 5 ativos" deixaria o limite dependendo de um invariante
 * mantido em outro arquivo; aqui ele é aritmético.
 */
export function applyReferralDiscount(
  total: number,
  activeDiscountPercents: number[],
): { total: number; discountPercent: number; discountValue: number } {
  const somado = activeDiscountPercents.reduce((acc, p) => acc + p, 0);
  const discountPercent = Math.min(Math.max(0, somado), MAX_DISCOUNT_PERCENT);

  // Arredondado a 2 casas porque vira dinheiro na cobrança do Asaas, e ponto
  // flutuante acumula resto (0.1 + 0.2 !== 0.3).
  const discountValue = Number(((total * discountPercent) / 100).toFixed(2));

  return {
    total: Number((total - discountValue).toFixed(2)),
    discountPercent,
    discountValue,
  };
}

/**
 * Decide, para um conjunto de descontos, o que expira e o que é promovido.
 *
 * Devolve ids em vez de mexer no banco, para que a regra possa ser exercitada
 * sem Postgres e para que a escrita aconteça em uma transação só.
 *
 * A ordem da promoção é por antiguidade de CONQUISTA (`createdAt`): quem indicou
 * primeiro entra primeiro. Ordenar por qualquer outro critério faria a fila
 * mudar de dono a cada varredura.
 */
export function resolveDiscountQueue(
  discounts: Array<{
    id: string;
    status: 'PENDING' | 'ACTIVE' | 'EXPIRED';
    expiresAt: Date | null;
    createdAt: Date;
  }>,
  now: Date = new Date(),
): { toExpire: string[]; toActivate: string[] } {
  const toExpire = discounts
    .filter((d) => d.status === 'ACTIVE' && d.expiresAt !== null && d.expiresAt <= now)
    .map((d) => d.id);

  const expirando = new Set(toExpire);
  const aindaAtivos = discounts.filter(
    (d) => d.status === 'ACTIVE' && !expirando.has(d.id),
  ).length;

  const vagas = Math.max(0, MAX_SIMULTANEOUS_DISCOUNTS - aindaAtivos);

  const toActivate = discounts
    .filter((d) => d.status === 'PENDING')
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .slice(0, vagas)
    .map((d) => d.id);

  return { toExpire, toActivate };
}
