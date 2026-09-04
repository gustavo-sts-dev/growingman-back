-- Trava de cobrança do add-on de WhatsApp próprio.
--
-- Default false: ninguém ganha o add-on de graça na migração. Como nenhuma
-- barbearia conectou número ainda, isso não tira nada de ninguém.
ALTER TABLE "Tenant" ADD COLUMN "wa_addon_enabled" BOOLEAN NOT NULL DEFAULT false;
