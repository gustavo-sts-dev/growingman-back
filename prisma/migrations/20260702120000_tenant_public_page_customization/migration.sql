-- Personalização da página pública do cliente (conteúdo/estrutura).
-- Colunas aditivas: nullable ou com DEFAULT, seguras para linhas existentes.

ALTER TABLE "Tenant" ADD COLUMN "address" VARCHAR(255);
ALTER TABLE "Tenant" ADD COLUMN "page_headline" VARCHAR(120);
ALTER TABLE "Tenant" ADD COLUMN "page_subheadline" VARCHAR(280);
ALTER TABLE "Tenant" ADD COLUMN "hero_layout" VARCHAR(20) NOT NULL DEFAULT 'center';
ALTER TABLE "Tenant" ADD COLUMN "show_stats" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Tenant" ADD COLUMN "show_team" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Tenant" ADD COLUMN "show_reviews" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Tenant" ADD COLUMN "stat_clients" VARCHAR(20);
ALTER TABLE "Tenant" ADD COLUMN "stat_rating" VARCHAR(20);
ALTER TABLE "Tenant" ADD COLUMN "stat_experience" VARCHAR(20);
