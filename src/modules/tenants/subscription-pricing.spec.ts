import { describe, it, expect } from 'vitest';
import {
  calculateSubscriptionPricing,
  SUBSCRIPTION_BASE_PRICE,
  SUBSCRIPTION_PRICE_PER_BARBER,
} from './subscription-pricing';

describe('calculateSubscriptionPricing', () => {
  it('cobra só a base quando não há profissional ativo', () => {
    expect(calculateSubscriptionPricing(0).total).toBe(110);
  });

  it.each([
    [1, 125],
    [2, 140],
    [5, 185],
    [10, 260],
  ])('cobra %i profissionais por R$ %i', (barbeiros, esperado) => {
    expect(calculateSubscriptionPricing(barbeiros).total).toBe(esperado);
  });

  it('devolve as parcelas do cálculo para a tela poder explicar o valor', () => {
    expect(calculateSubscriptionPricing(3)).toEqual({
      basePrice: SUBSCRIPTION_BASE_PRICE,
      pricePerBarber: SUBSCRIPTION_PRICE_PER_BARBER,
      activeBarbers: 3,
      total: 155,
    });
  });

  it('trata contagem negativa ou fracionária como piso zero/inteiro', () => {
    // Defensivo: a contagem vem do banco, mas um valor estranho não pode virar
    // mensalidade negativa nem centavos aleatórios na cobrança.
    expect(calculateSubscriptionPricing(-3).total).toBe(110);
    expect(calculateSubscriptionPricing(2.7).total).toBe(140);
  });

  it('mantém o total com no máximo duas casas decimais', () => {
    const total = calculateSubscriptionPricing(7).total;
    expect(Number.isInteger(total * 100)).toBe(true);
  });
});
