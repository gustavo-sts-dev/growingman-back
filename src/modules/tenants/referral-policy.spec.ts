import { describe, it, expect } from 'vitest';
import {
  applyReferralDiscount,
  resolveDiscountQueue,
  MAX_DISCOUNT_PERCENT,
  MAX_SIMULTANEOUS_DISCOUNTS,
} from './referral-policy';

const d = (
  id: string,
  status: 'PENDING' | 'ACTIVE' | 'EXPIRED',
  createdAt: string,
  expiresAt: string | null = null,
) => ({ id, status, createdAt: new Date(createdAt), expiresAt: expiresAt ? new Date(expiresAt) : null });

describe('applyReferralDiscount', () => {
  it('sem desconto, o total não muda', () => {
    expect(applyReferralDiscount(140, [])).toEqual({
      total: 140,
      discountPercent: 0,
      discountValue: 0,
    });
  });

  it('uma indicação tira 10% do total', () => {
    expect(applyReferralDiscount(200, [10])).toEqual({
      total: 180,
      discountPercent: 10,
      discountValue: 20,
    });
  });

  it('cinco indicações chegam a 50%', () => {
    const r = applyReferralDiscount(200, [10, 10, 10, 10, 10]);
    expect(r.discountPercent).toBe(MAX_DISCOUNT_PERCENT);
    expect(r.total).toBe(100);
  });

  it('nunca passa do teto, mesmo recebendo ativos demais', () => {
    // O limite é aritmético aqui de propósito: confiar só no invariante "nunca
    // haverá mais de 5 ativos" deixaria o teto dependendo de outro arquivo.
    const r = applyReferralDiscount(200, [10, 10, 10, 10, 10, 10, 10]);
    expect(r.discountPercent).toBe(50);
    expect(r.total).toBe(100);
  });

  it('incide sobre o TOTAL, não só sobre a base', () => {
    // 110 de base + 15 x 6 profissionais = 200. Quem indicou espera metade da
    // conta, não metade de uma parcela dela.
    expect(applyReferralDiscount(200, [10, 10]).total).toBe(160);
  });

  it('arredonda a 2 casas — o valor vira dinheiro no gateway', () => {
    // 155.55 x 30% = 46.665, uma fração de centavo. O meio centavo cai para
    // baixo (46.665 em ponto flutuante fica logo ABAIXO da metade exata), o que
    // favorece a barbearia em um centavo — aceitável; o que não pode é sair
    // valor com mais de duas casas para o Asaas.
    const r = applyReferralDiscount(155.55, [10, 10, 10]);
    expect(r.discountValue).toBe(46.66);
    expect(r.total).toBe(108.89);
  });

  it('desconto e total sempre fecham em centavos inteiros', () => {
    // O invariante que importa: o Asaas recusa (ou trunca) valores com mais de
    // duas casas, e um resto de ponto flutuante vazaria direto para a cobrança.
    for (const base of [110, 140.4, 155.55, 199.99, 233.33]) {
      for (const n of [1, 2, 3, 4, 5]) {
        const r = applyReferralDiscount(base, Array(n).fill(10));
        expect(Number.isInteger(Math.round(r.total * 100))).toBe(true);
        expect(r.total).toBe(Number(r.total.toFixed(2)));
        expect(r.discountValue).toBe(Number(r.discountValue.toFixed(2)));
      }
    }
  });
});

describe('resolveDiscountQueue', () => {
  const agora = new Date('2026-06-01T12:00:00Z');

  it('expira o ativo cujo prazo acabou', () => {
    const r = resolveDiscountQueue(
      [d('a', 'ACTIVE', '2026-03-01', '2026-05-31')],
      agora,
    );
    expect(r.toExpire).toEqual(['a']);
  });

  it('não expira ativo dentro do prazo', () => {
    const r = resolveDiscountQueue(
      [d('a', 'ACTIVE', '2026-05-01', '2026-08-01')],
      agora,
    );
    expect(r.toExpire).toEqual([]);
  });

  it('promove o próximo da fila quando um ativo expira', () => {
    const r = resolveDiscountQueue(
      [
        d('velho', 'ACTIVE', '2026-03-01', '2026-05-31'),
        d('fila', 'PENDING', '2026-04-01'),
      ],
      agora,
    );
    expect(r.toExpire).toEqual(['velho']);
    expect(r.toActivate).toEqual(['fila']);
  });

  it('promove por ordem de CONQUISTA, não de leitura do banco', () => {
    // Se a fila reordenasse a cada varredura, mudaria de dono sem motivo.
    const r = resolveDiscountQueue(
      [
        d('c', 'PENDING', '2026-05-03'),
        d('a', 'PENDING', '2026-05-01'),
        d('b', 'PENDING', '2026-05-02'),
      ],
      agora,
    );
    expect(r.toActivate).toEqual(['a', 'b', 'c']);
  });

  it(`nunca deixa mais de ${MAX_SIMULTANEOUS_DISCOUNTS} ativos ao mesmo tempo`, () => {
    const ativos = ['a', 'b', 'c', 'd', 'e'].map((id) =>
      d(id, 'ACTIVE', '2026-05-01', '2026-09-01'),
    );
    const fila = ['f', 'g'].map((id) => d(id, 'PENDING', '2026-05-02'));

    const r = resolveDiscountQueue([...ativos, ...fila], agora);

    expect(r.toExpire).toEqual([]);
    expect(r.toActivate).toEqual([]); // teto cheio: ninguém entra
  });

  it('libera exatamente as vagas que vagaram', () => {
    const r = resolveDiscountQueue(
      [
        d('x1', 'ACTIVE', '2026-01-01', '2026-05-01'), // expira
        d('x2', 'ACTIVE', '2026-01-02', '2026-05-02'), // expira
        d('ok', 'ACTIVE', '2026-04-01', '2026-09-01'), // fica
        d('f1', 'PENDING', '2026-02-01'),
        d('f2', 'PENDING', '2026-02-02'),
        d('f3', 'PENDING', '2026-02-03'),
        d('f4', 'PENDING', '2026-02-04'),
      ],
      agora,
    );

    expect(r.toExpire).toEqual(['x1', 'x2']);
    // 5 vagas - 1 que continua ativo = 4 entradas.
    expect(r.toActivate).toEqual(['f1', 'f2', 'f3', 'f4']);
  });

  it('ativo sem prazo NÃO expira', () => {
    // Um ACTIVE sem expires_at é dado inconsistente; sumir com ele em silêncio
    // esconderia o defeito. Melhor deixá-lo valendo e visível.
    const r = resolveDiscountQueue([d('a', 'ACTIVE', '2026-01-01', null)], agora);
    expect(r.toExpire).toEqual([]);
  });

  it('já expirados são ignorados', () => {
    const r = resolveDiscountQueue([d('a', 'EXPIRED', '2026-01-01', '2026-02-01')], agora);
    expect(r).toEqual({ toExpire: [], toActivate: [] });
  });
});

describe("applyReferralDiscount — abatimento em reais (quem foi indicado)", () => {
  it("abate o valor fixo do total", () => {
    const r = applyReferralDiscount(70, { percents: [], amounts: [15] });
    expect(r.total).toBe(55);
    expect(r.discountValue).toBe(15);
  });

  it("aplica o PERCENTUAL primeiro e o fixo depois", () => {
    // A ordem muda o resultado. 200 com 10% = 180; menos 15 = 165.
    // Na ordem inversa seria (200-15) * 0.9 = 166.50 — o percentual incidiria
    // sobre base menor e entregaria menos do que as duas promessas somadas.
    const r = applyReferralDiscount(200, { percents: [10], amounts: [15] });
    expect(r.total).toBe(165);
    expect(r.discountValue).toBe(35);
  });

  it("nunca deixa o total negativo", () => {
    // 50% do teto mais o bônus poderiam passar do preço; a plataforma não paga
    // a barbearia para usar o sistema.
    const r = applyReferralDiscount(20, { percents: [10, 10, 10, 10, 10], amounts: [15] });
    expect(r.total).toBe(0);
    // E o desconto informado é o que coube, não o prometido.
    expect(r.discountValue).toBe(20);
  });

  it("aceita a forma antiga, só com percentuais", () => {
    // Compatibilidade: nem todo chamador precisou mudar de uma vez.
    expect(applyReferralDiscount(200, [10, 10]).total).toBe(160);
  });

  it("sem desconto nenhum, o total não muda", () => {
    expect(applyReferralDiscount(70, { percents: [], amounts: [] })).toEqual({
      total: 70,
      discountPercent: 0,
      discountValue: 0,
    });
  });
});
