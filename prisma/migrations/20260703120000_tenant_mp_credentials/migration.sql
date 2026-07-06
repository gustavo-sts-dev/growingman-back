-- Credenciais Mercado Pago do dono da barbearia (pagamento PIX do cliente).
-- Colunas nullable: nem todo tenant tem pagamento online ativo.
-- TODO(SEC-6-1): mp_access_token é um segredo e deve ser cifrado em repouso.
ALTER TABLE "Tenant" ADD COLUMN "mp_access_token" VARCHAR(255);
ALTER TABLE "Tenant" ADD COLUMN "mp_user_id" VARCHAR(255);
