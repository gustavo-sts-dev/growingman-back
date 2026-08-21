-- Largura da imagem do topo, em % da coluna onde ela é exibida.
-- 100 preserva o comportamento de quem já tinha imagem: ocupa a coluna inteira.
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "hero_image_width" INTEGER NOT NULL DEFAULT 100;
