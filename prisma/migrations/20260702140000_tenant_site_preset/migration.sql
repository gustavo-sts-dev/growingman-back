-- Preset de layout do site inteiro (estrutura da página pública).
ALTER TABLE "Tenant" ADD COLUMN "site_preset" VARCHAR(30) NOT NULL DEFAULT 'classic';
