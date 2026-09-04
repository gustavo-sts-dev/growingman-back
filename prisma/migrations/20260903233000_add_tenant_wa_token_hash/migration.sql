-- Chave de busca do webhook: a uazapi manda o token da instância no corpo do
-- evento, e o token guardado é cifrado com IV aleatório (não pesquisável).
-- Guardamos o SHA-256 do token em claro para resolver o tenant numa consulta.
--
-- Migração separada da que criou as colunas de propósito: aquela pode já ter
-- sido aplicada, e reescrever migração aplicada quebra o histórico do Prisma.
ALTER TABLE "Tenant" ADD COLUMN "wa_instance_token_hash" VARCHAR(64);

-- UNIQUE: um token pertence a uma instância, que pertence a uma barbearia. Se
-- duas linhas apontassem para o mesmo, o webhook não saberia de quem é o evento.
CREATE UNIQUE INDEX "Tenant_wa_instance_token_hash_key" ON "Tenant"("wa_instance_token_hash");
