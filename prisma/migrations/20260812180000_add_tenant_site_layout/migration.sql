-- Configuração versionada do editor visual da página pública.
-- NULL mantém o layout legado e permite migração gradual por tenant.
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "site_layout" JSONB;
