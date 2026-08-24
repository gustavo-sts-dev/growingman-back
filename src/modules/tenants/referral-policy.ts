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

/** Abatimento em reais que a barbearia INDICADA ganha ao entrar. */
export const REFERRED_DISCOUNT_AMOUNT = 15;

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
export interface DescontosAtivos {
  /** Percentuais de quem indicou (10% por indicação). */
  percents: number[];
  /** Abatimentos em reais de quem foi indicado. */
  amounts: number[];
}

export function applyReferralDiscount(
  total: number,
  ativos: DescontosAtivos | number[],
): { total: number; discountPercent: number; discountValue: number } {
  // Aceita a forma antiga (só percentuais) para não obrigar todo chamador a
  // mudar de uma vez.
  const { percents, amounts } = Array.isArray(ativos)
    ? { percents: ativos, amounts: [] as number[] }
    : ativos;

  const somado = percents.reduce((acc, p) => acc + p, 0);
  const discountPercent = Math.min(Math.max(0, somado), MAX_DISCOUNT_PERCENT);

  // Arredondado a 2 casas porque vira dinheiro na cobrança do Asaas, e ponto
  // flutuante acumula resto (0.1 + 0.2 !== 0.3).
  const doPercentual = Number(((total * discountPercent) / 100).toFixed(2));

  /*
    Percentual PRIMEIRO, valor fixo depois.
    A ordem muda o resultado, então precisa ser uma decisão e não um acaso:
    aplicar os R$ 15 antes faria o percentual incidir sobre uma base menor e
    entregar menos desconto do que a soma das duas promessas. Nesta ordem, cada
    parte vale exatamente o que foi anunciado.
  */
  const doFixo = amounts.reduce((acc, v) => acc + Math.max(0, v), 0);

  // Piso em zero: quem acumula 50% mais o bônus não passa a receber da gente.
  const bruto = Math.max(0, total - doPercentual - doFixo);
  const finalTotal = Number(bruto.toFixed(2));

  return {
    total: finalTotal,
    discountPercent,
    // O valor abatido de fato — já considerando o piso, senão a tela mostraria
    // um desconto maior do que o preço.
    discountValue: Number((total - finalTotal).toFixed(2)),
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
