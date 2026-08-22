-- Assinatura recorrente da barbearia no Asaas.
--
-- Até aqui o onboarding gerava UMA fatura avulsa e nada mais: não havia
-- cobrança mensal nem como saber quem estava em dia. O Asaas gera as cobranças
-- a partir da assinatura, então não existe cron de faturamento do nosso lado —
-- o que chega são webhooks de COBRANÇA (o Asaas não tem webhook de assinatura),
-- e são eles que movem `subscription_status`.
--
-- `subscription_status` é SEPARADO de `is_active` de propósito: inadimplência
-- tira a página pública do ar, mas o dono precisa continuar entrando no painel
-- para pagar. Um campo só faria o corte trancar a pessoa do lado de fora.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SubscriptionStatus') THEN
    CREATE TYPE "SubscriptionStatus" AS ENUM (
      'TRIAL',
      'ACTIVE',
      'OVERDUE',
      'SUSPENDED',
      'CANCELED'
    );
  END IF;
END $$;

ALTER TABLE "Tenant"
  ADD COLUMN IF NOT EXISTS "asaas_customer_id" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "asaas_subscription_id" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "subscription_status" "SubscriptionStatus" NOT NULL DEFAULT 'TRIAL',
  ADD COLUMN IF NOT EXISTS "overdue_since" TIMESTAMPTZ;

-- O webhook chega com o id da assinatura e precisa achar o tenant por ele.
CREATE INDEX IF NOT EXISTS "Tenant_asaas_subscription_id_idx"
  ON "Tenant"("asaas_subscription_id");
