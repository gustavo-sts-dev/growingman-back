-- Vincula o lançamento financeiro ao atendimento que o originou.
--
-- Sem esse vínculo não havia como desfazer a receita de um agendamento
-- cancelado depois de finalizado: só restava adivinhar por valor/descrição, o
-- que erra quando dois cortes iguais acontecem no mesmo dia.
--
-- Nullable de propósito: lançamentos manuais (despesa, vale, sangria) e vendas
-- de balcão não nascem de um agendamento. ON DELETE SET NULL preserva o
-- histórico financeiro se o agendamento for removido.

ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "booking_id" UUID;

CREATE INDEX IF NOT EXISTS "Transaction_booking_id_idx" ON "Transaction"("booking_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Transaction_booking_id_fkey'
  ) THEN
    ALTER TABLE "Transaction"
      ADD CONSTRAINT "Transaction_booking_id_fkey"
      FOREIGN KEY ("booking_id") REFERENCES "Booking"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
