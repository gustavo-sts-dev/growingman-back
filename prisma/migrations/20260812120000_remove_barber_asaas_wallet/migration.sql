-- As comissões permanecem no CommissionLedger e são repassadas pelo gestor.
-- O Asaas é usado somente pela plataforma para cobrar a assinatura do SaaS;
-- pagamentos de cortes utilizam exclusivamente a conta Mercado Pago do tenant.
ALTER TABLE "BarberProfile" DROP COLUMN IF EXISTS "asaas_wallet_id";
ALTER TABLE "Tenant" DROP COLUMN IF EXISTS "asaas_wallet_id";
