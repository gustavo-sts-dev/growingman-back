import { describe, it, expect } from 'vitest';
import { analyticsQuerySchema, MAX_RANGE_DAYS } from './analytics.schema';

const base = { from: '2026-03-01', to: '2026-03-31' };

describe('analyticsQuerySchema', () => {
  it('aceita o período mínimo válido', () => {
    expect(analyticsQuerySchema.parse(base)).toMatchObject(base);
  });

  it('aceita filtros opcionais de profissional e serviço', () => {
    const r = analyticsQuerySchema.parse({
      ...base,
      barberId: '11111111-1111-4111-8111-111111111111',
      serviceId: '22222222-2222-4222-8222-222222222222',
    });
    expect(r.barberId).toBeDefined();
    expect(r.serviceId).toBeDefined();
  });

  it('recusa data fora do formato AAAA-MM-DD', () => {
    // A data vira `new Date(...)` logo adiante; texto livre viraria Invalid Date
    // e o erro nasceria lá embaixo, sem dizer qual campo estava errado.
    expect(() => analyticsQuerySchema.parse({ ...base, from: '01/03/2026' })).toThrow();
    expect(() => analyticsQuerySchema.parse({ ...base, from: 'ontem' })).toThrow();
  });

  it('recusa período invertido', () => {
    expect(() =>
      analyticsQuerySchema.parse({ from: '2026-03-31', to: '2026-03-01' }),
    ).toThrow(/inicial não pode ser depois/i);
  });

  it('aceita um único dia', () => {
    expect(() =>
      analyticsQuerySchema.parse({ from: '2026-03-01', to: '2026-03-01' }),
    ).not.toThrow();
  });

  it(`recusa período acima de ${MAX_RANGE_DAYS} dias`, () => {
    // Rota autenticada, mas um `from` de 2010 faria varrer anos de agendamento
    // a cada abertura da tela.
    expect(() =>
      analyticsQuerySchema.parse({ from: '2020-01-01', to: '2026-01-01' }),
    ).toThrow(/não pode passar de/i);
  });

  it('aceita exatamente o limite', () => {
    // 2026-03-01 + 730 dias = 2028-02-29 (2028 é bissexto) → 731 dias inclusivos.
    expect(() =>
      analyticsQuerySchema.parse({ from: '2026-03-01', to: '2028-02-29' }),
    ).not.toThrow();
  });

  it('recusa id que não é uuid', () => {
    expect(() => analyticsQuerySchema.parse({ ...base, barberId: 'any' })).toThrow();
    expect(() => analyticsQuerySchema.parse({ ...base, serviceId: '123' })).toThrow();
  });

  it('exige as duas datas', () => {
    expect(() => analyticsQuerySchema.parse({ from: '2026-03-01' })).toThrow();
    expect(() => analyticsQuerySchema.parse({})).toThrow();
  });
});
