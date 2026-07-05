import { z } from 'zod';

// ── Onboarding SaaS (criação de tenant + admin) ──────────────────────────────
export const onboardingSchema = z.object({
  adminName: z.string().min(3),
  adminEmail: z.string().trim().toLowerCase().email(),
  adminCpfCnpj: z.string().min(11),
  adminPassword: z.string().min(6),
  tenantName: z.string().min(3),
  tenantSlug: z
    .string()
    .min(3)
    .regex(/^[a-z0-9-]+$/, 'O slug deve conter apenas letras minúsculas, números e hifens'),
});

// ── Update do próprio tenant (PATCH /tenants/my) ─────────────────────────────
// Schema = allowlist de campos atualizáveis pelo dono. Campos administrativos
// (plan_tier, asaas_wallet_id, is_active, id, timestamps) NÃO estão aqui e por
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
  font_family: z.string().optional(),
  logo_url: z.string().nullable().optional(),
  cancellation_policy_hours: z.number().int().min(0).optional(),
  global_commission_rate: z.number().min(0).max(100).optional(),
  privacy_policy_url: z.string().nullable().optional(),
  terms_of_service_url: z.string().nullable().optional(),
  site_preset: z.string().nullable().optional(),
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
  // Credenciais Mercado Pago do DONO. string (conectar/trocar) ou null (desconectar).
  // TODO(SEC-6-1): mp_access_token é SEGREDO — cifrar em repouso; nunca devolver cru.
  mp_access_token: z.string().nullable().optional(),
  mp_user_id: z.string().nullable().optional(),
});

export type OnboardingInput = z.infer<typeof onboardingSchema>;
export type UpdateMyTenantInput = z.infer<typeof updateMyTenantSchema>;
