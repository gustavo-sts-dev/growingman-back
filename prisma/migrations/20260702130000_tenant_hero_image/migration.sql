-- Imagem de capa do hero (presets de layout com imagem). Coluna nullable, segura.
ALTER TABLE "Tenant" ADD COLUMN "hero_image_url" VARCHAR(1024);
