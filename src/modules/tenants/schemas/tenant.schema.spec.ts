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

// ─────────────────────────────────────────────────────────────────────────────
// SEC: as colunas do Tenant têm tamanhos exatos. Enquanto o schema não os
// repetia, um valor grande demais só falhava no Postgres e voltava como 500 —
// erro de servidor sob demanda para qualquer dono de barbearia.
// ─────────────────────────────────────────────────────────────────────────────
describe('updateMyTenantSchema — limites espelhados do banco', () => {
  const CORES = [
    'theme_bg',
    'theme_card',
    'theme_text',
    'theme_title',
    'theme_button_bg',
    'theme_button_text',
    'theme_accent',
  ] as const;

  it.each(CORES)('%s aceita hex de 6 dígitos (o que os presets mandam)', (campo) => {
    expect(updateMyTenantSchema.parse({ [campo]: '#1A2B3C' })[campo]).toBe('#1A2B3C');
  });

  it.each(CORES)('%s recusa valor que não é cor — a coluna é VarChar(7)', (campo) => {
    // 'red' caberia em 7 chars mas não é hex; a string longa estouraria a coluna.
    expect(updateMyTenantSchema.safeParse({ [campo]: 'red' }).success).toBe(false);
    expect(updateMyTenantSchema.safeParse({ [campo]: '#'.padEnd(300, 'a') }).success).toBe(false);
  });

  it('recusa CSS injetado numa cor', () => {
    // Custom property (--theme-bg) aceita quase qualquer token; sem esta
    // validação dava para plantar um url() na página pública.
    expect(
      updateMyTenantSchema.safeParse({ theme_bg: 'red; background: url(https://evil.test/x.png)' })
        .success,
    ).toBe(false);
  });

  it.each([
    ['page_headline', 120],
    ['page_subheadline', 280],
    ['address', 255],
    ['stat_clients', 20],
    ['stat_rating', 20],
    ['stat_experience', 20],
    ['name', 255],
  ])('%s corta no limite da coluna (%i)', (campo, max) => {
    expect(updateMyTenantSchema.safeParse({ [campo]: 'a'.repeat(max) }).success).toBe(true);
    expect(updateMyTenantSchema.safeParse({ [campo]: 'a'.repeat(max + 1) }).success).toBe(false);
  });

  it('slug ganhou mínimo — antes o PATCH aceitava o que o cadastro proibia', () => {
    expect(updateMyTenantSchema.safeParse({ slug: 'ab' }).success).toBe(false);
    expect(updateMyTenantSchema.safeParse({ slug: 'barbearia-do-ze' }).success).toBe(true);
  });

  it('hero_layout virou enum: só os layouts que o renderizador conhece', () => {
    for (const ok of ['center', 'left', 'image-bg', 'image-split']) {
      expect(updateMyTenantSchema.safeParse({ hero_layout: ok }).success).toBe(true);
    }
    expect(updateMyTenantSchema.safeParse({ hero_layout: 'qualquer-coisa' }).success).toBe(false);
  });
});

describe('updateMyTenantSchema — URLs que viram src/href na página pública', () => {
  // hero_image_url saiu do schema junto com a opção de imagem no topo.
  const CAMPOS = ['logo_url', 'privacy_policy_url', 'terms_of_service_url'] as const;

  it.each(CAMPOS)('%s aceita http(s), caminho relativo e vazio', (campo) => {
    for (const ok of ['https://cdn.test/a.png', 'http://cdn.test/a.png', '/uploads/a.png', '']) {
      expect(updateMyTenantSchema.safeParse({ [campo]: ok }).success).toBe(true);
    }
  });

  it.each(CAMPOS)('%s recusa javascript: e data:', (campo) => {
    // Hoje logo_url só vira <img src>, onde javascript: não executa. O bloqueio
    // é para o dia em que qualquer um destes campos virar um <a href>.
    expect(updateMyTenantSchema.safeParse({ [campo]: 'javascript:alert(1)' }).success).toBe(false);
    expect(
      updateMyTenantSchema.safeParse({ [campo]: 'data:text/html,<script>alert(1)</script>' })
        .success,
    ).toBe(false);
  });

  it.each(CAMPOS)('%s recusa URL acima de VarChar(1024)', (campo) => {
    const gigante = 'https://cdn.test/' + 'a'.repeat(1100);
    expect(updateMyTenantSchema.safeParse({ [campo]: gigante }).success).toBe(false);
  });
});

describe('onboardingSchema — rota pública de cadastro', () => {
  const valido = {
    adminName: 'Gustavo Silva',
    adminEmail: 'gustavo@teste.com',
    adminCpfCnpj: '12345678901',
    adminPassword: 'senha-bem-segura-123',
    tenantName: 'Barbearia do Zé',
    tenantSlug: 'barbearia-do-ze',
  };

  it('aceita um cadastro legítimo', () => {
    expect(onboardingSchema.safeParse(valido).success).toBe(true);
  });

  it('recusa senha gigante — o bcrypt roda a cada tentativa numa rota pública', () => {
    expect(
      onboardingSchema.safeParse({ ...valido, adminPassword: 'a'.repeat(129) }).success,
    ).toBe(false);
  });

  it('recusa slug acima de 63 caracteres', () => {
    expect(onboardingSchema.safeParse({ ...valido, tenantSlug: 'a'.repeat(64) }).success).toBe(
      false,
    );
  });

  it('descarta campos extras — ninguém vira SUPERADMIN pelo formulário', () => {
    const parsed = onboardingSchema.parse({ ...valido, role: 'SUPERADMIN', is_active: true });
    expect(parsed).not.toHaveProperty('role');
    expect(parsed).not.toHaveProperty('is_active');
  });
});
