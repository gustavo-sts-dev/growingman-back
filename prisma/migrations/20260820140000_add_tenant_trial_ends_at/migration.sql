-- Fim do período de cortesia da assinatura (promoção de lançamento).
-- NULL = barbearia entrou pagando; data no futuro = ainda em cortesia.
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "trial_ends_at" TIMESTAMPTZ;
