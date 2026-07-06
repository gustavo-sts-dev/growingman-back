import { describe, it, expect } from 'vitest';
import { updateMyTenantSchema } from './tenant.schema';

describe('updateMyTenantSchema — numéricos vindos do formulário', () => {
  it('aceita global_commission_rate como STRING (bug do template) e coage para número', () => {
    const parsed = updateMyTenantSchema.parse({ global_commission_rate: '50' });
    expect(parsed.global_commission_rate).toBe(50);
    expect(typeof parsed.global_commission_rate).toBe('number');
  });

  it('aceita o número puro também', () => {
    const parsed = updateMyTenantSchema.parse({ global_commission_rate: 42 });
    expect(parsed.global_commission_rate).toBe(42);
  });

  it('trata string vazia como AUSENTE (não vira 0)', () => {
    const parsed = updateMyTenantSchema.parse({ global_commission_rate: '' });
    expect(parsed.global_commission_rate).toBeUndefined();
  });

  it('coage os demais numéricos (cancellation_policy_hours, slot_interval_minutes)', () => {
    const parsed = updateMyTenantSchema.parse({
      cancellation_policy_hours: '3',
      slot_interval_minutes: '30',
    });
    expect(parsed.cancellation_policy_hours).toBe(3);
    expect(parsed.slot_interval_minutes).toBe(30);
  });

  it('ainda valida os limites após coagir (commission > 100 falha)', () => {
    expect(() => updateMyTenantSchema.parse({ global_commission_rate: '150' })).toThrow();
  });

  it('ainda valida o intervalo de slot (menor que 5 falha)', () => {
    expect(() => updateMyTenantSchema.parse({ slot_interval_minutes: '2' })).toThrow();
  });

  it('string não-numérica dá erro de validação (não silencia)', () => {
    expect(() => updateMyTenantSchema.parse({ global_commission_rate: 'abc' })).toThrow();
  });

  it('não deixa passar campos fora da allowlist (mass-assignment)', () => {
    const parsed = updateMyTenantSchema.parse({
      name: 'Barbearia X',
      plan_tier: 'ENTERPRISE', // não permitido
      is_active: false, // não permitido
    } as any);
    expect(parsed).not.toHaveProperty('plan_tier');
    expect(parsed).not.toHaveProperty('is_active');
    expect(parsed.name).toBe('Barbearia X');
  });

  it('valida coerência de expediente (fechamento antes da abertura falha)', () => {
    expect(() =>
      updateMyTenantSchema.parse({ opening_time: '18:00', closing_time: '08:00' }),
    ).toThrow();
  });
});
