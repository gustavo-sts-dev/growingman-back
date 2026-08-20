import { z } from 'zod';

// Horário no formato 'HH:mm' (00:00–23:59). Reutilizado no expediente do tenant.
const hhmm = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário deve estar no formato HH:mm (24h).');

// Numérico "amigável a formulário": o frontend envia números como string (ex.: "50")
// e um campo em branco como "" — que NÃO deve virar 0. Trata ""/null como ausente
// (undefined) e coage o resto para número. Recebe o schema numérico interno já com
// as constraints (.int()/.min()/.max()) para preservar as validações.
const formNumber = (inner: z.ZodNumber) =>
  z.preprocess((v) => {
    if (v === '' || v === null || v === undefined) return undefined;
    if (typeof v === 'string') {
      const n = Number(v);
      return Number.isNaN(n) ? v : n; // string não-numérica passa adiante → erro claro
    }
    return v;
    // inner.optional(): ""/null/ausente viram undefined e são aceitos (PATCH parcial);
    // um número inválido (fora do min/max ou NaN-string) ainda falha na validação.
  }, inner.optional());

const siteSectionTypeSchema = z.enum(['hero', 'stats', 'services', 'team', 'cta']);

const heroElementPositionSchema = z.object({
  visible: z.boolean().optional(),
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
  width: z.number().min(5).max(100),
  height: z.number().min(5).max(100),
  zIndex: z.number().int().min(0).max(20),
  fontSize: z.number().int().min(8).max(200).optional(),
  align: z.enum(['left', 'center', 'right']),
})
  .refine((element) => element.x + element.width <= 100, 'O elemento ultrapassa a largura do hero.')
  .refine((element) => element.y + element.height <= 100, 'O elemento ultrapassa a altura do hero.');

const heroCanvasSchema = z.object({
  height: z.number().int().min(280).max(1200),
  elements: z.object({
    brand: heroElementPositionSchema,
    title: heroElementPositionSchema,
    description: heroElementPositionSchema,
    button: heroElementPositionSchema,
    image: heroElementPositionSchema,
  }),
});

export const siteLayoutSchema = z.object({
  version: z.literal(1),
  sections: z
    .array(z.object({
      id: siteSectionTypeSchema,
      visible: z.boolean(),
    }))
    .min(2)
    .max(5)
    .refine(
      (sections) => new Set(sections.map((section) => section.id)).size === sections.length,
      'Cada seção pode aparecer apenas uma vez.',
    )
    .refine(
      (sections) => sections.some((section) => section.id === 'hero' && section.visible),
      'O topo da página deve permanecer visível.',
    )
    .refine(
      (sections) => sections.some((section) => section.id === 'services' && section.visible),
      'A seção de serviços deve permanecer visível.',
    ),
  hero: z.object({
    alignment: z.enum(['left', 'center']),
    mobileHeight: z.enum(['compact', 'screen']),
    imagePosition: z.enum(['top', 'center', 'bottom']),
    freeform: z.object({
      enabled: z.boolean(),
      content: z.object({
        brand: z.string().max(80),
        title: z.string().max(120),
        description: z.string().max(280),
        buttonLabel: z.string().max(40),
      }).optional(),
      imageMode: z.enum(['background', 'element']),
      overlayOpacity: z.number().int().min(0).max(90),
      backgroundX: z.number().min(0).max(100),
      backgroundY: z.number().min(0).max(100),
      desktop: heroCanvasSchema,
      mobile: heroCanvasSchema,
    }).optional(),
  }),
});

// ── Onboarding SaaS (criação de tenant + admin) ──────────────────────────────
export const onboardingSchema = z.object({
  adminName: z.string().min(3),
  adminEmail: z.string().trim().toLowerCase().email(),
  adminCpfCnpj: z.string().min(11),
  adminPassword: z.string().min(12, 'A senha deve ter pelo menos 12 caracteres'),
  tenantName: z.string().min(3),
  tenantSlug: z
    .string()
    .min(3)
    .regex(/^[a-z0-9-]+$/, 'O slug deve conter apenas letras minúsculas, números e hifens'),
});

// ── Update do próprio tenant (PATCH /tenants/my) ─────────────────────────────
// Schema = allowlist de campos atualizáveis pelo dono. Campos administrativos
// (plan_tier, is_active, id, timestamps) NÃO estão aqui e por
// isso não podem ser setados pelo cliente (mass-assignment protection).
// Todos opcionais (é um PATCH parcial).
export const updateMyTenantSchema = z.object({
  name: z.string().min(1).optional(),
  slug: z
    .string()
    .regex(/^[a-z0-9-]+$/, 'O slug deve conter apenas letras minúsculas, números e hifens')
    .optional(),
  theme_bg: z.string().optional(),
  theme_card: z.string().optional(),
  theme_text: z.string().optional(),
  theme_title: z.string().optional(),
  theme_button_bg: z.string().optional(),
  theme_button_text: z.string().optional(),
  theme_accent: z.string().optional(),
  font_family: z
    .enum(['Inter', 'Archivo', 'Playfair Display', 'DM Sans', 'Oswald', 'Poppins', 'Space Grotesk'])
    .optional(),
  logo_url: z.string().nullable().optional(),
  // formNumber: o frontend envia esses numéricos como string ("50") e vazio como "".
  cancellation_policy_hours: formNumber(z.number().int().min(0)).optional(),
  global_commission_rate: formNumber(z.number().min(0).max(100)).optional(),
  privacy_policy_url: z.string().nullable().optional(),
  terms_of_service_url: z.string().nullable().optional(),
  site_preset: z.enum(['classic', 'editorial', 'showcase', 'split', 'minimal', 'custom']).nullable().optional(),
  address: z.string().nullable().optional(),
  page_headline: z.string().nullable().optional(),
  page_subheadline: z.string().nullable().optional(),
  hero_layout: z.string().nullable().optional(),
  hero_image_url: z.string().nullable().optional(),
  show_stats: z.boolean().optional(),
  show_team: z.boolean().optional(),
  show_reviews: z.boolean().optional(),
  stat_clients: z.string().nullable().optional(),
  stat_rating: z.string().nullable().optional(),
  stat_experience: z.string().nullable().optional(),
  site_layout: siteLayoutSchema.nullable().optional(),
  // Credenciais Mercado Pago do DONO. string (conectar/trocar) ou null (desconectar).
  // TODO(SEC-6-1): mp_access_token é SEGREDO — cifrar em repouso; nunca devolver cru.
  mp_access_token: z.string().nullable().optional(),
  mp_user_id: z.string().nullable().optional(),

  // Expediente / grade de horários. Horários em 'HH:mm' (24h). Almoço aceita null
  // (sem pausa). O intervalo é em minutos (5..240).
  opening_time: hhmm.optional(),
  closing_time: hhmm.optional(),
  lunch_start: hhmm.nullable().optional(),
  lunch_end: hhmm.nullable().optional(),
  slot_interval_minutes: formNumber(z.number().int().min(5).max(240)).optional(),
})
  // Coerência do expediente: fechamento depois da abertura; almoço dentro do dia.
  .refine(
    (d) => !(d.opening_time && d.closing_time) || d.opening_time < d.closing_time,
    { message: 'O horário de fechamento deve ser depois do de abertura.', path: ['closing_time'] },
  )
  .refine(
    (d) => !(d.lunch_start && d.lunch_end) || d.lunch_start < d.lunch_end,
    { message: 'O fim do almoço deve ser depois do início.', path: ['lunch_end'] },
  );

export type OnboardingInput = z.infer<typeof onboardingSchema>;
export type UpdateMyTenantInput = z.infer<typeof updateMyTenantSchema>;
