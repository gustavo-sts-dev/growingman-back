import { describe, it, expect } from 'vitest';
import {
  calculateSubscriptionPricing,
  SUBSCRIPTION_BASE_PRICE,
  SUBSCRIPTION_PRICE_PER_BARBER,
} from './subscription-pricing';

/**
 * Os valores esperados são DERIVADOS das constantes, não escritos à mão.
 *
 * Antes eram números fixos (110, 125, 140…), e uma mudança de preço quebrava
 * oito testes que estavam certos — o que ensina a corrigir teste no reflexo, e
 * é assim que uma falha de verdade passa despercebida no meio das falsas.
 * O que estes testes garantem é a FÓRMULA: base + adicional por profissional,
 * com piso em zero e duas casas decimais.
 */
const esperado = (barbeiros: number) =>
  SUBSCRIPTION_BASE_PRICE + SUBSCRIPTION_PRICE_PER_BARBER * barbeiros;

describe('calculateSubscriptionPricing', () => {
  it('cobra só a base quando não há profissional ativo', () => {
    expect(calculateSubscriptionPricing(0).total).toBe(SUBSCRIPTION_BASE_PRICE);
  });

  it.each([1, 2, 5, 10])('cobra %i profissionais pela base mais o adicional', (barbeiros) => {
    expect(calculateSubscriptionPricing(barbeiros).total).toBe(esperado(barbeiros));
  });

  it('devolve as parcelas do cálculo para a tela poder explicar o valor', () => {
    expect(calculateSubscriptionPricing(3)).toEqual({
      basePrice: SUBSCRIPTION_BASE_PRICE,
      pricePerBarber: SUBSCRIPTION_PRICE_PER_BARBER,
      activeBarbers: 3,
      total: esperado(3),
    });
  });

  it('trata contagem negativa ou fracionária como piso zero/inteiro', () => {
    // Defensivo: a contagem vem do banco, mas um valor estranho não pode virar
    // mensalidade negativa nem centavos aleatórios na cobrança.
    expect(calculateSubscriptionPricing(-3).total).toBe(esperado(0));
    expect(calculateSubscriptionPricing(2.7).total).toBe(esperado(2));
  });

  it('mantém o total com no máximo duas casas decimais', () => {
    const total = calculateSubscriptionPricing(7).total;
    expect(Number.isInteger(total * 100)).toBe(true);
  });
});
