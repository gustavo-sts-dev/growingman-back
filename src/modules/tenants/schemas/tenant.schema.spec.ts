import { describe, it, expect } from 'vitest';
import { onboardingSchema, updateMyTenantSchema } from './tenant.schema';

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

  it('rejeita família de fonte arbitrária que poderia quebrar o contexto CSS', () => {
    expect(() =>
      updateMyTenantSchema.parse({
        font_family: '</style><script>alert(1)</script>',
      }),
    ).toThrow();
  });

  it('aceita apenas presets públicos conhecidos', () => {
    expect(updateMyTenantSchema.parse({ site_preset: 'minimal' }).site_preset).toBe('minimal');
    expect(updateMyTenantSchema.parse({ site_preset: 'custom' }).site_preset).toBe('custom');
    expect(() => updateMyTenantSchema.parse({ site_preset: 'custom-script' })).toThrow();
  });

  it('aceita layout visual versionado e rejeita seções duplicadas ou essenciais ocultas', () => {
    const validLayout = {
      version: 1 as const,
      sections: [
        { id: 'hero' as const, visible: true },
        { id: 'services' as const, visible: true },
        { id: 'team' as const, visible: false },
      ],
      hero: {
        alignment: 'left' as const,
        mobileHeight: 'compact' as const,
        imagePosition: 'center' as const,
      },
    };

    expect(updateMyTenantSchema.parse({ site_layout: validLayout }).site_layout).toEqual(validLayout);
    expect(() => updateMyTenantSchema.parse({
      site_layout: {
        ...validLayout,
        sections: [
          { id: 'hero', visible: true },
          { id: 'hero', visible: true },
          { id: 'services', visible: true },
        ],
      },
    })).toThrow();
    expect(() => updateMyTenantSchema.parse({
      site_layout: {
        ...validLayout,
        sections: validLayout.sections.map((section) =>
          section.id === 'services' ? { ...section, visible: false } : section,
        ),
      },
    })).toThrow();
  });

  it('valida limites do hero com posicionamento livre e camadas', () => {
    const position = { x: 10, y: 20, width: 50, height: 20, zIndex: 3, align: 'left' as const };
    const canvas = {
      height: 640,
      elements: {
        brand: position,
        title: position,
        description: position,
        button: position,
        image: position,
      },
    };
    const layout = {
      version: 1 as const,
      sections: [
        { id: 'hero' as const, visible: true },
        { id: 'services' as const, visible: true },
      ],
      hero: {
        alignment: 'left' as const,
        mobileHeight: 'compact' as const,
        imagePosition: 'center' as const,
        freeform: {
          enabled: true,
          content: {
            brand: 'Barbearia Central',
            title: 'Seu estilo começa aqui',
            description: 'Reserve seu horário.',
            buttonLabel: 'Agendar agora',
          },
          imageMode: 'element' as const,
          overlayOpacity: 55,
          backgroundX: 50,
          backgroundY: 50,
          desktop: canvas,
          mobile: { ...canvas, height: 620 },
        },
      },
    };

    expect(updateMyTenantSchema.parse({ site_layout: layout }).site_layout).toEqual(layout);
    expect(() => updateMyTenantSchema.parse({
      site_layout: {
        ...layout,
        hero: {
          ...layout.hero,
          freeform: { ...layout.hero.freeform, desktop: { ...canvas, height: 1600 } },
        },
      },
    })).toThrow();
    expect(() => updateMyTenantSchema.parse({
      site_layout: {
        ...layout,
        hero: {
          ...layout.hero,
          freeform: {
            ...layout.hero.freeform,
            desktop: {
              ...canvas,
              elements: { ...canvas.elements, title: { ...position, zIndex: 99 } },
            },
          },
        },
      },
    })).toThrow();
    expect(() => updateMyTenantSchema.parse({
      site_layout: {
        ...layout,
        hero: {
          ...layout.hero,
          freeform: {
            ...layout.hero.freeform,
            content: { ...layout.hero.freeform.content, buttonLabel: 'x'.repeat(41) },
          },
        },
      },
    })).toThrow();
  });

  it('exige ao menos 12 caracteres na senha de onboarding', () => {
    const input = {
      adminName: 'Administrador',
      adminEmail: 'admin@example.com',
      adminCpfCnpj: '12345678901',
      tenantName: 'Barbearia Segura',
      tenantSlug: 'barbearia-segura',
    };

    expect(() => onboardingSchema.parse({ ...input, adminPassword: 'curta123' })).toThrow();
    expect(
      onboardingSchema.parse({ ...input, adminPassword: 'senha-segura-123' }).adminPassword,
    ).toBe('senha-segura-123');
  });
});
