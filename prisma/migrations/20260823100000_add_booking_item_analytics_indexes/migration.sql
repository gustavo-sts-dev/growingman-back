-- Índices para os cortes da página de análise.
--
-- `BookingItem` só tinha índice em `booking_id`, que serve para montar UM
-- agendamento. A análise faz o caminho oposto: parte do profissional ou do
-- serviço e agrega o período inteiro — sem estes índices, cada gráfico varria
-- todos os itens da barbearia.
--
-- Compostos com `tenant_id` na frente porque nenhuma consulta cruza barbearias:
-- o filtro de tenant é sempre o primeiro a ser aplicado.

CREATE INDEX IF NOT EXISTS "BookingItem_tenant_id_barber_profile_id_idx"
  ON "BookingItem"("tenant_id", "barber_profile_id");

CREATE INDEX IF NOT EXISTS "BookingItem_tenant_id_catalog_item_id_idx"
  ON "BookingItem"("tenant_id", "catalog_item_id");
