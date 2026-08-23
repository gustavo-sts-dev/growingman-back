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

// ── Limites espelhados do banco ──────────────────────────────────────────────
// As colunas do Tenant têm tamanhos exatos (VarChar(7) nas cores, VarChar(120)
// na headline, VarChar(20) nas estatísticas...) e o schema não repetia nenhum
// deles. Valor grande demais só falhava lá no Postgres e voltava como 500 — ou
// seja, qualquer dono de barbearia gerava erro de servidor à vontade só salvando
// as configurações. Validar na borda vira 400 com mensagem útil.

/** Cor hexadecimal de 6 dígitos — exatamente os 7 caracteres que a coluna aceita. */
const hexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use uma cor hexadecimal no formato #1A2B3C');

/**
 * URL http(s) ou caminho relativo, com teto de tamanho.
 *
 * SEC: recusa `javascript:` e `data:`. Estes campos viram `src`/`href` na página
 * pública da barbearia; aceitar string livre aqui deixa um XSS armado esperando
 * alguém trocar um `<img>` por um `<a>`. String vazia passa — é como o
 * formulário representa "não preenchido".
 */
const webUrl = (max: number) =>
  z
    .string()
    .max(max)
    .refine(
      (v) => v === '' || /^https?:\/\//i.test(v) || v.startsWith('/'),
      'A URL deve começar com http://, https:// ou /',
    );

// ── Onboarding SaaS (criação de tenant + admin) ──────────────────────────────
export const onboardingSchema = z.object({
  adminName: z.string().min(3).max(255),
  adminEmail: z.string().trim().toLowerCase().email().max(255),
  adminCpfCnpj: z.string().min(11).max(18),
  // O teto da senha não é frescura: o bcrypt roda a cada tentativa e a rota é
  // pública, então senha sem limite é CPU do servidor de graça para quem quiser.
  adminPassword: z
    .string()
    .min(12, 'A senha deve ter pelo menos 12 caracteres')
    .max(128, 'A senha deve ter no máximo 128 caracteres'),
  tenantName: z.string().min(3).max(255),
  tenantSlug: z
    .string()
    .min(3)
    .max(63)
    .regex(/^[a-z0-9-]+$/, 'O slug deve conter apenas letras minúsculas, números e hifens'),
  /**
   * Código de indicação de outra barbearia. Opcional.
   *
   * Normalizado para maiúscula porque o código é gerado e comparado em caixa
   * alta — quem digitar em minúscula perderia o desconto de quem o indicou.
   * Vazio vira `undefined`: o campo do formulário manda "" quando não preenchido,
   * e "" não é um código inválido, é ausência de código.
   */
  referralCode: z
    .string()
    .trim()
    .toUpperCase()
    .max(16)
    .optional()
    .transform((v) => (v ? v : undefined)),
});

/** Params de `GET /tenants/:slug` — mesma regra do slug criado no onboarding. */
export const tenantSlugParamsSchema = z.object({
  slug: z
    .string()
    .min(3)
    .max(63)
    .regex(/^[a-z0-9-]+$/, 'Slug inválido'),
});

// ── Update do próprio tenant (PATCH /tenants/my) ─────────────────────────────
// Schema = allowlist de campos atualizáveis pelo dono. Campos administrativos
// (plan_tier, is_active, id, timestamps) NÃO estão aqui e por
// isso não podem ser setados pelo cliente (mass-assignment protection).
//
// Os campos de assinatura (subscription_status, overdue_since, asaas_*) seguem a
// mesma regra, e aqui isso vale dinheiro: `is_active` é o que a suspensão por
// inadimplência desliga. Se qualquer um deles entrasse nesta allowlist, o dono
// reativaria a própria barbearia por um PATCH, sem pagar.
// Todos opcionais (é um PATCH parcial).
export const updateMyTenantSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  slug: z
    .string()
    .min(3)
    .max(63)
    .regex(/^[a-z0-9-]+$/, 'O slug deve conter apenas letras minúsculas, números e hifens')
    .optional(),
  theme_bg: hexColor.optional(),
  theme_card: hexColor.optional(),
  theme_text: hexColor.optional(),
  theme_title: hexColor.optional(),
  theme_button_bg: hexColor.optional(),
  theme_button_text: hexColor.optional(),
  theme_accent: hexColor.optional(),
  font_family: z
    .enum(['Inter', 'Archivo', 'Playfair Display', 'DM Sans', 'Oswald', 'Poppins', 'Space Grotesk'])
    .optional(),
  logo_url: webUrl(1024).nullable().optional(),
  // formNumber: o frontend envia esses numéricos como string ("50") e vazio como "".
  cancellation_policy_hours: formNumber(z.number().int().min(0)).optional(),
  global_commission_rate: formNumber(z.number().min(0).max(100)).optional(),
  privacy_policy_url: webUrl(1024).nullable().optional(),
  terms_of_service_url: webUrl(1024).nullable().optional(),
  site_preset: z.enum(['classic', 'editorial', 'showcase', 'split', 'minimal', 'custom']).nullable().optional(),
  address: z.string().max(255).nullable().optional(),
  page_headline: z.string().max(120).nullable().optional(),
  page_subheadline: z.string().max(280).nullable().optional(),
  // Enum em vez de string livre: são os layouts que o renderizador conhece.
  // 'image-bg' segue aceito porque tenants antigos ainda têm esse valor gravado.
  hero_layout: z
    .enum(['center', 'left', 'image-bg', 'image-split'])
    .nullable()
    .optional(),
  show_stats: z.boolean().optional(),
  show_team: z.boolean().optional(),
  show_reviews: z.boolean().optional(),
  stat_clients: z.string().max(20).nullable().optional(),
  stat_rating: z.string().max(20).nullable().optional(),
  stat_experience: z.string().max(20).nullable().optional(),
  site_layout: siteLayoutSchema.nullable().optional(),
  // Credenciais Mercado Pago do DONO. string (conectar/trocar) ou null (desconectar).
  // TODO(SEC-6-1): mp_access_token é SEGREDO — cifrar em repouso; nunca devolver cru.
  mp_access_token: z.string().max(255).nullable().optional(),
  mp_user_id: z.string().max(255).nullable().optional(),

  // Expediente / grade de horários. Horários em 'HH:mm' (24h). Almoço aceita null
  // (sem pausa). O intervalo é em minutos (5..240).
  opening_time: hhmm.optional(),
  closing_time: hhmm.optional(),
  lunch_start: hhmm.nullable().optional(),
  lunch_end: hhmm.nullable().optional(),
  slot_interval_minutes: formNumber(z.number().int().min(5).max(240)).optional(),

  // Dias em que a barbearia abre. 0 = domingo … 6 = sábado.
  // `Set` para recusar duplicata: [1,1,1] passaria pelo range e gravaria lixo.
  open_weekdays: z
    .array(z.number().int().min(0).max(6))
    .max(7)
    .refine((d) => new Set(d).size === d.length, {
      message: 'Dia da semana repetido.',
    })
    .optional(),

  // Expediente próprio de sábado. Null = sábado segue o expediente geral.
  saturday_opening_time: hhmm.nullable().optional(),
  saturday_closing_time: hhmm.nullable().optional(),
  saturday_lunch_start: hhmm.nullable().optional(),
  saturday_lunch_end: hhmm.nullable().optional(),
})
  // Coerência do expediente: fechamento depois da abertura; almoço dentro do dia.
  .refine(
    (d) => !(d.opening_time && d.closing_time) || d.opening_time < d.closing_time,
    { message: 'O horário de fechamento deve ser depois do de abertura.', path: ['closing_time'] },
  )
  .refine(
    (d) => !(d.lunch_start && d.lunch_end) || d.lunch_start < d.lunch_end,
    { message: 'O fim do almoço deve ser depois do início.', path: ['lunch_end'] },
  )
  // Sábado: abertura e fechamento andam juntos. Meia configuração obrigaria o
  // sistema a inventar o outro limite, e a barbearia só descobriria o palpite
  // olhando a agenda.
  .refine(
    (d) =>
      d.saturday_opening_time === undefined ||
      d.saturday_closing_time === undefined ||
      !!d.saturday_opening_time === !!d.saturday_closing_time,
    {
      message: 'Informe abertura e fechamento do sábado, ou deixe os dois vazios.',
      path: ['saturday_closing_time'],
    },
  )
  .refine(
    (d) =>
      !(d.saturday_opening_time && d.saturday_closing_time) ||
      d.saturday_opening_time < d.saturday_closing_time,
    {
      message: 'O fechamento do sábado deve ser depois da abertura.',
      path: ['saturday_closing_time'],
    },
  )
  .refine(
    (d) =>
      !(d.saturday_lunch_start && d.saturday_lunch_end) ||
      d.saturday_lunch_start < d.saturday_lunch_end,
    {
      message: 'O fim do almoço de sábado deve ser depois do início.',
      path: ['saturday_lunch_end'],
    },
  );

export type OnboardingInput = z.infer<typeof onboardingSchema>;
export type UpdateMyTenantInput = z.infer<typeof updateMyTenantSchema>;
