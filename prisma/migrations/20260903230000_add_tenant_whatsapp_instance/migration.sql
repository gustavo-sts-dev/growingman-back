-- Instância uazapi própria da barbearia, para mensagens de AGENDAMENTO ao
-- cliente dela. O número do sistema (envs globais) segue atendendo PIN de login
-- e avisos da plataforma.
--
-- Todas as colunas são nuláveis e sem default: tenant que não conectou continua
-- enviando pelo número do sistema, então a migração não muda comportamento de
-- ninguém no deploy. wa_instance_token guarda o token JÁ CIFRADO
-- (iv+authTag+ciphertext em base64), por isso 512 e não 255.
ALTER TABLE "Tenant" ADD COLUMN "wa_instance_id" VARCHAR(120);
ALTER TABLE "Tenant" ADD COLUMN "wa_instance_token" VARCHAR(512);
ALTER TABLE "Tenant" ADD COLUMN "wa_number" VARCHAR(20);
ALTER TABLE "Tenant" ADD COLUMN "wa_connected_at" TIMESTAMPTZ;
