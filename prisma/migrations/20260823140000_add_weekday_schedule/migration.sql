-- Dias de funcionamento e expediente próprio de sábado.
--
-- Até aqui havia UM expediente para os sete dias: a barbearia que fecha domingo
-- e sai mais cedo no sábado não tinha como dizer isso, e a página pública
-- oferecia horários que ninguém ia atender.
--
-- `open_weekdays` nasce com os SETE dias de propósito. Esse é exatamente o
-- comportamento anterior; qualquer outro default faria as barbearias já
-- cadastradas perderem dias de agenda no dia do deploy, sem ninguém ter pedido.

ALTER TABLE "Tenant"
  ADD COLUMN IF NOT EXISTS "open_weekdays" INTEGER[] NOT NULL DEFAULT ARRAY[0,1,2,3,4,5,6],
  ADD COLUMN IF NOT EXISTS "saturday_opening_time" VARCHAR(5),
  ADD COLUMN IF NOT EXISTS "saturday_closing_time" VARCHAR(5),
  ADD COLUMN IF NOT EXISTS "saturday_lunch_start" VARCHAR(5),
  ADD COLUMN IF NOT EXISTS "saturday_lunch_end" VARCHAR(5);
