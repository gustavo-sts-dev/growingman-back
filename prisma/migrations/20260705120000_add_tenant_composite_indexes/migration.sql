-- PERF-3-1: índices compostos para os filtros mais usados por tenant.
-- Queries já existentes no código rodavam sem índice de suporte (seq scan):
--   - booking.service.getAll filtra Booking por (tenant_id, status) e (tenant_id, start_time)
--   - finance.service filtra Transaction por (tenant_id, created_at) no dashboard do dia
--   - crm/dashboard/barbers filtram User por (tenant_id, role)
-- Todos aditivos; não removem nem alteram índices existentes.

CREATE INDEX "Booking_tenant_id_status_idx" ON "Booking"("tenant_id", "status");
CREATE INDEX "Booking_tenant_id_start_time_idx" ON "Booking"("tenant_id", "start_time");
CREATE INDEX "Transaction_tenant_id_created_at_idx" ON "Transaction"("tenant_id", "created_at");
CREATE INDEX "User_tenant_id_role_idx" ON "User"("tenant_id", "role");
