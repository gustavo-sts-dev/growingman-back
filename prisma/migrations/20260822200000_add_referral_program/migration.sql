-- Programa de indicação: 10% de desconto por barbearia indicada, 3 meses cada,
-- até 5 simultâneos (teto de 50%). Os excedentes esperam em fila e entram
-- conforme os antigos expiram.
--
-- Duas decisões estão codificadas nas constraints e valem mais que comentário:
--
-- 1. `referred_tenant_id` é UNIQUE — cada barbearia só pode ser indicada uma
--    vez. Sem isso dois donos reivindicariam o mesmo cadastro e a plataforma
--    pagaria dois descontos pela mesma barbearia nova.
--
-- 2. `expires_at` é NULLABLE — o prazo de 3 meses só começa na ATIVAÇÃO. Quem
--    indicasse seis barbearias no mesmo mês veria o sexto desconto expirar sem
--    nunca ter valido um dia se a validade contasse da conquista.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ReferralDiscountStatus') THEN
    CREATE TYPE "ReferralDiscountStatus" AS ENUM ('PENDING', 'ACTIVE', 'EXPIRED');
  END IF;
END $$;

ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "referral_code" VARCHAR(16);

CREATE UNIQUE INDEX IF NOT EXISTS "Tenant_referral_code_key"
  ON "Tenant"("referral_code");

CREATE TABLE IF NOT EXISTS "Referral" (
  "id"                 UUID NOT NULL DEFAULT uuid_generate_v4(),
  "referrer_tenant_id" UUID NOT NULL,
  "referred_tenant_id" UUID NOT NULL,
  "confirmed_at"       TIMESTAMPTZ,
  "created_at"         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Referral_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "Referral_referred_tenant_id_key"
  ON "Referral"("referred_tenant_id");
CREATE INDEX IF NOT EXISTS "Referral_referrer_tenant_id_idx"
  ON "Referral"("referrer_tenant_id");

CREATE TABLE IF NOT EXISTS "ReferralDiscount" (
  "id"           UUID NOT NULL DEFAULT uuid_generate_v4(),
  "tenant_id"    UUID NOT NULL,
  "referral_id"  UUID NOT NULL,
  "status"       "ReferralDiscountStatus" NOT NULL DEFAULT 'PENDING',
  "percent"      INTEGER NOT NULL DEFAULT 10,
  "activated_at" TIMESTAMPTZ,
  "expires_at"   TIMESTAMPTZ,
  "created_at"   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReferralDiscount_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ReferralDiscount_referral_id_key"
  ON "ReferralDiscount"("referral_id");
-- A varredura procura exatamente por isto: ativos cujo prazo acabou.
CREATE INDEX IF NOT EXISTS "ReferralDiscount_status_expires_at_idx"
  ON "ReferralDiscount"("status", "expires_at");
CREATE INDEX IF NOT EXISTS "ReferralDiscount_tenant_id_status_idx"
  ON "ReferralDiscount"("tenant_id", "status");

ALTER TABLE "Referral"
  DROP CONSTRAINT IF EXISTS "Referral_referrer_tenant_id_fkey",
  ADD CONSTRAINT "Referral_referrer_tenant_id_fkey"
    FOREIGN KEY ("referrer_tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Referral"
  DROP CONSTRAINT IF EXISTS "Referral_referred_tenant_id_fkey",
  ADD CONSTRAINT "Referral_referred_tenant_id_fkey"
    FOREIGN KEY ("referred_tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ReferralDiscount"
  DROP CONSTRAINT IF EXISTS "ReferralDiscount_tenant_id_fkey",
  ADD CONSTRAINT "ReferralDiscount_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ReferralDiscount"
  DROP CONSTRAINT IF EXISTS "ReferralDiscount_referral_id_fkey",
  ADD CONSTRAINT "ReferralDiscount_referral_id_fkey"
    FOREIGN KEY ("referral_id") REFERENCES "Referral"("id") ON DELETE CASCADE ON UPDATE CASCADE;
