-- Expediente / grade de horários por tenant (availability).
-- Aditivo e seguro: todas as colunas têm DEFAULT que reproduz EXATAMENTE a grade
-- hardcoded anterior (08:00–18:00, almoço 12:00–13:00, slots de 30min), então os
-- tenants existentes não mudam de comportamento após a migração.
-- Horários em 'HH:mm' no fuso da barbearia (America/Sao_Paulo).
ALTER TABLE "Tenant" ADD COLUMN "opening_time" VARCHAR(5) NOT NULL DEFAULT '08:00';
ALTER TABLE "Tenant" ADD COLUMN "closing_time" VARCHAR(5) NOT NULL DEFAULT '18:00';
-- Almoço opcional (nullable): se qualquer um for NULL, não há pausa.
ALTER TABLE "Tenant" ADD COLUMN "lunch_start" VARCHAR(5) DEFAULT '12:00';
ALTER TABLE "Tenant" ADD COLUMN "lunch_end" VARCHAR(5) DEFAULT '13:00';
ALTER TABLE "Tenant" ADD COLUMN "slot_interval_minutes" INTEGER NOT NULL DEFAULT 30;
