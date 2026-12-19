import z from "zod";
import dotenv from "dotenv";

dotenv.config();

/**
 * `z.coerce.boolean()` faz `Boolean(valorDaEnv)` — e como env vars do dotenv
 * SEMPRE chegam como string, `Boolean("false")` é `true` (qualquer string não
 * vazia é truthy em JS)! Isso fazia `COOKIE_SECURE=false` no `.env` ser lido
 * como `true`, forçando cookies `Secure` mesmo em HTTP local — o navegador
 * descarta esses cookies silenciosamente e o login "funciona" (200) mas a
 * sessão nunca fica salva. Este helper compara a string real.
 */
const booleanEnv = (defaultValue: boolean) =>
  z.preprocess((val) => {
    if (val === undefined) return defaultValue;
    if (typeof val === "boolean") return val;
    return String(val).trim().toLowerCase() === "true";
  }, z.boolean());

const optionalString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().optional(),
);

/**
 * Segredo opcional com tamanho mínimo.
 *
 * `z.string().min(24).optional()` NÃO cobre string vazia: `optional` só aceita
 * ausência, então `CHAVE=` no .env falha o mínimo e derruba o boot inteiro — e
 * chave declarada vazia é exatamente o que o .env.example instrui a ter. O
 * preprocess trata vazio como ausente, como o `optionalString` acima.
 */
const optionalSecret = (min: number) =>
  z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().min(min).optional(),
  );

const envSchema = z.object({
  PORT: z.coerce.number().default(3333),
  // SEC: JWT_SECRET deve ter pelo menos 32 caracteres para HMAC-SHA256 seguro.
  JWT_SECRET: z
    .string()
    .min(32, "JWT_SECRET deve ter pelo menos 32 caracteres"),
  // DATABASE_URL validada aqui (antes era lida diretamente em prisma.ts sem validação).
  DATABASE_URL: z
    .string()
    .url("DATABASE_URL deve ser uma URL de conexão válida"),
  // URL com pooler para o runtime (ex.: Prisma Postgres na Vercel). Quando
  // definida, o pool de conexões a prioriza sobre DATABASE_URL.
  DATABASE_URL_POOLED: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().url("DATABASE_URL_POOLED deve ser uma URL de conexão válida").optional(),
  ),
  RESEND_API_KEY: z.string().optional().default("re_123456789"),
  RESEND_FROM_EMAIL: z.string().optional().default("onboarding@resend.dev"),
  // URL base do frontend (Next). Usada para montar links em e-mails, ex.: reset de senha.
  FRONT_URL: z.string().optional().default("http://localhost:3000"),
  ASAAS_API_KEY: z.string().optional().default(""),
  ASAAS_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),
  /**
   * Cobrança da assinatura no onboarding. Fora de produção vem DESLIGADA por
   * padrão, para que criar uma barbearia localmente não dependa do Asaas.
   *
   * Não tem `.default()` de propósito: o valor final é resolvido no `transform`
   * lá embaixo, porque o padrão depende de `NODE_ENV`. Em produção o
   * `superRefine` recusa o boot se alguém tentar desligar.
   */
  BILLING_ENABLED: z.preprocess(
    (val) =>
      val === undefined ? undefined : String(val).trim().toLowerCase() === "true",
    z.boolean().optional(),
  ),
  // Mercado Pago (pagamento PIX do cliente). O access_token do PAGAMENTO vem do
  // TENANT (banco), não daqui. Este env é só a base URL da API REST do MP (opcional).
  MERCADO_PAGO_BASE_URL: z
    .string()
    .optional()
    .default("https://api.mercadopago.com"),
  // Secret para validar a assinatura (x-signature) dos webhooks do MP.
  MERCADO_PAGO_WEBHOOK_SECRET: z.string().optional(),
  PUBLIC_API_URL: z.string().url().default('http://localhost:3001'),
  // OAuth do MP: o dono da barbearia conecta a conta dele em vez de colar um
  // access_token na mão. Credenciais da APLICAÇÃO (não da conta) — só existem se
  // a aplicação tiver o modelo marketplace/plataforma no painel do MP.
  // A redirect URI precisa ser HTTPS: o MP recusa http (nem localhost de rede).
  MERCADO_PAGO_CLIENT_ID: z.string().optional(),
  MERCADO_PAGO_CLIENT_SECRET: z.string().optional(),
  MERCADO_PAGO_REDIRECT_URI: z.string().optional(),
  // URL pública do FRONT (para onde devolvemos o dono após o callback do OAuth).
  SITE_URL: z.string().optional(),
  // SEC-6-1: cifra segredos em repouso (tokens do MP). 32 bytes em base64.
  // Trocar esta chave torna ILEGÍVEIS os segredos já cifrados — os tenants
  // precisariam reconectar a conta do Mercado Pago.
  ENCRYPTION_KEY: z.string().optional(),
  // Z-API (WhatsApp)
  ZAPI_INSTANCE_ID: z.string().optional(),
  ZAPI_TOKEN: z.string().optional(),
  ZAPI_CLIENT_TOKEN: z.string().optional(),
  // Segredo no CAMINHO do webhook da Z-API. Ela não assina o payload nem manda
  // header de autenticação, então a URL secreta é a única barreira possível.
  // Sem isto configurado, o endpoint responde 404 e não aceita nada.
  ZAPI_WEBHOOK_SECRET: optionalSecret(24),
  // uazapi (WhatsApp) — provedor de RESERVA. Só é acionado quando a Z-API
  // falha ou não está configurada; ver `whatsapp.service.ts`. Um par: sem os
  // dois preenchidos o fallback fica desligado.
  // Ex.: UAZAPI_BASE_URL=https://<subdominio>.uazapi.com
  UAZAPI_BASE_URL: optionalString,
  UAZAPI_TOKEN: optionalString,
  // Token de ADMINISTRAÇÃO do servidor uazapi (header `admintoken`). Credencial
  // DIFERENTE e mais poderosa que UAZAPI_TOKEN: aquele é de uma instância e só
  // envia mensagem; este cria, lista e apaga instância de QUALQUER barbearia do
  // servidor. Só o fluxo de conexão do painel usa (ver uazapi-admin.service.ts).
  // Sem ele, nenhuma barbearia consegue plugar número próprio — e o envio segue
  // funcionando normalmente pelo número do sistema.
  UAZAPI_ADMIN_TOKEN: optionalString,
  // Servidor onde vivem as instâncias DAS BARBEARIAS. Vazio = mesmo servidor do
  // número do sistema (UAZAPI_BASE_URL), que é o arranjo mais barato.
  //
  // Separar custa uma assinatura a mais e compra isolamento: o servidor das
  // barbearias hospeda N sessões de WhatsApp Web disputando memória, e se o
  // número do sistema estiver junto, uma degradação lá derruba no mesmo instante
  // o PIN de login — ou seja, o dono não consegue nem entrar no painel para ver
  // o que houve. O admintoken acompanha este endereço, não o de cima.
  UAZAPI_TENANT_BASE_URL: optionalString,
  // Teto de instâncias do plano contratado no servidor uazapi. Existe para a
  // enésima barbearia receber uma mensagem nossa em vez de um erro cru do
  // provedor no meio do pareamento. 0 = sem limite conhecido.
  UAZAPI_MAX_INSTANCES: z.coerce.number().int().min(0).default(0),
  // Segredo no CAMINHO do webhook da uazapi. Mesma razão do da Z-API: é a
  // barreira que não depende de nada que o provedor mande no corpo. Separado do
  // UAZAPI_TOKEN de propósito — aquele dá direito de ENVIAR mensagem, e URL
  // vaza fácil (log de proxy, referer). Sem isto, o endpoint responde 404.
  UAZAPI_WEBHOOK_SECRET: optionalSecret(24),
  // Segredo do webhook do servidor DAS BARBEARIAS (o lite). Cada servidor uazapi
  // tem o seu, então são dois: o de cima atende o número do sistema, este atende
  // as instâncias das barbearias.
  //
  // Vazio = usa o de cima, que é o caso de quem roda tudo num servidor só. Os
  // dois caem na MESMA rota: o receptor aceita qualquer um dos dois no caminho,
  // e quem identifica de quem é o evento continua sendo o token no corpo.
  UAZAPI_TENANT_WEBHOOK_SECRET: optionalSecret(24),
  // Chave da API da Anthropic, para o agente de atendimento. Sem ela o agente
  // não responde e o cliente recebe o fallback — link de agendamento e telefone
  // do barbeiro —, que é o mesmo caminho de quando a cota acaba.
  ANTHROPIC_API_KEY: optionalString,
  // Endpoint alternativo compatível com a API da Anthropic (OpenRouter, por
  // exemplo). Vazio = API da Anthropic direto, que é mais barato por não ter a
  // margem do intermediário.
  ANTHROPIC_BASE_URL: optionalString,
  GOOGLE_CLIENT_ID: z.string().optional(),
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  ALLOWED_ORIGINS: z.string().default("http://localhost:5173"),
  COOKIE_SAME_SITE: z.enum(["lax", "strict", "none"]).default("lax"),
  COOKIE_SECURE: booleanEnv(false),
  COOKIE_HTTP_ONLY: booleanEnv(true),
  COOKIE_PATH: z.string().default("/"),
  // Opcional de propósito: `redis-client.ts` e `rate-limit.ts` já funcionam sem
  // Redis (rate limit cai para memória). O schema exigia — e isso impedia subir
  // o backend em qualquer host antes de provisionar a instância de Redis.
  REDIS_URL: optionalString,
  // ── Storage S3 (MinIO em dev / S3 em prod) ──
  // Sem endpoint, o AWS SDK usa o endpoint oficial do S3 e a cadeia padrão de
  // credenciais (incluindo IAM Role/Instance Profile na EC2).
  S3_ENDPOINT: optionalString,
  S3_PRESIGN_ENDPOINT: optionalString,
  S3_REGION: z.string().default("us-east-1"),
  S3_ACCESS_KEY: optionalString,
  S3_SECRET_KEY: optionalString,
  S3_BUCKET: z.string().default("growingman-uploads"),
  S3_PUBLIC_URL: z.string().default("http://localhost:9000"),
  // ── Web Push (VAPID) — notificações de agendamento no painel PWA ──
  // Opcionais de propósito: sem as duas chaves o envio de push fica desligado e
  // isso é registrado no log (ver push.service.ts), do mesmo jeito que o Redis
  // ausente desliga os lembretes — nunca derruba o boot. Gerar o par uma vez com
  // `npx web-push generate-vapid-keys`; a pública precisa bater com a
  // NEXT_PUBLIC_VAPID_PUBLIC_KEY do frontend.
  VAPID_PUBLIC_KEY: optionalString,
  VAPID_PRIVATE_KEY: optionalString,
  // Exigido pelo protocolo: um contato (mailto:) do responsável pelo app, que o
  // push service usa se precisar reportar abuso. Tem default para dev.
  VAPID_SUBJECT: z.string().default("mailto:contato@growingman.space"),
}).superRefine((values, context) => {
  const billingEnabled = values.BILLING_ENABLED ?? values.NODE_ENV === "production";

  // Produção sempre cobra. Desligar por env aqui seria entregar assinatura de graça.
  if (values.NODE_ENV === "production" && !billingEnabled) {
    context.addIssue({
      code: "custom",
      path: ["BILLING_ENABLED"],
      message: "BILLING_ENABLED não pode ser desligada em produção",
    });
  }

  // A chave só é exigida quando a cobrança está de fato ligada.
  if (billingEnabled && !values.ASAAS_API_KEY) {
    context.addIssue({
      code: "custom",
      path: ["ASAAS_API_KEY"],
      message:
        "ASAAS_API_KEY é obrigatória quando BILLING_ENABLED está ligada (padrão em produção)",
    });
  }
  if (Boolean(values.S3_ACCESS_KEY) !== Boolean(values.S3_SECRET_KEY)) {
    context.addIssue({
      code: "custom",
      path: ["S3_ACCESS_KEY"],
      message: "S3_ACCESS_KEY e S3_SECRET_KEY devem ser informadas juntas",
    });
  }
}).transform((values) => ({
  ...values,
  // Resolve o padrão que depende de NODE_ENV: cobra em produção, dispensa fora dela.
  BILLING_ENABLED: values.BILLING_ENABLED ?? values.NODE_ENV === "production",
}));

const _env = envSchema.safeParse(process.env);

if (!_env.success) {
  console.error("❌ Invalid environment variables", _env.error.format());
  if (process.env.VERCEL) {
    throw new Error("Invalid environment variables");
  }
  process.exit(1);
}

export const env = _env.data;
