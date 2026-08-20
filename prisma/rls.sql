-- RLS (Row-Level Security) Script para o Multi-tenant do Growingman 2026
-- ATENÇÃO: Rodar este script manualmente no PostgreSQL DEPOIS do comando "prisma migrate dev"

-- 1. Habilitar o RLS em todas as tabelas isoladas
ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "BarberProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CatalogItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "BarberItemOverride" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Booking" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "BookingItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Payment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CommissionLedger" ENABLE ROW LEVEL SECURITY;

-- 2. Criar a política (Policy) universal
-- O Fastify usará a variável de configuração "app.current_tenant_id" para injetar no contexto da conexão
-- Apenas usuários/bookings/etc pertencentes ao mesmo tenant poderão ser lidos, alterados, deletados.

-- Políticas para a Tabela User
CREATE POLICY tenant_isolation_users ON "User"
FOR ALL
USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- Políticas para a Tabela BarberProfile
CREATE POLICY tenant_isolation_barbers ON "BarberProfile"
FOR ALL
USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- Políticas para a Tabela CatalogItem
CREATE POLICY tenant_isolation_catalog ON "CatalogItem"
FOR ALL
USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- Políticas para a Tabela BarberItemOverride
CREATE POLICY tenant_isolation_overrides ON "BarberItemOverride"
FOR ALL
USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- Políticas para a Tabela Booking
CREATE POLICY tenant_isolation_bookings ON "Booking"
FOR ALL
USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- Políticas para a Tabela BookingItem
CREATE POLICY tenant_isolation_booking_items ON "BookingItem"
FOR ALL
USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- Políticas para a Tabela Payment
CREATE POLICY tenant_isolation_payments ON "Payment"
FOR ALL
USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- Políticas para a Tabela CommissionLedger
CREATE POLICY tenant_isolation_commissions ON "CommissionLedger"
FOR ALL
USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- NOTA: A Tabela "Tenant" NÃO tem RLS porque precisamos ler e gravar tenants (cadastro de novas barbearias) sem um tenant_id atrelado.
