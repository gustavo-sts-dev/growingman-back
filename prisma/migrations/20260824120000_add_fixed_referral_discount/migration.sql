-- Bônus de boas-vindas de quem FOI indicado: R$ 15 por 3 meses.
--
-- Até aqui só quem indicava ganhava algo (10% por indicação). Quem chegava pela
-- indicação não recebia nada — metade do incentivo faltava.
--
-- O desconto de quem é indicado é em REAIS, não em percentual, e por isso o
-- modelo ganha um discriminador. Converter R$ 15 num percentual equivalente
-- pareceria mais simples, mas amarraria o benefício ao preço vigente: uma
-- mudança de mensalidade mudaria em silêncio o que foi prometido.
--
-- `amount` é gravado por desconto (e não lido de uma constante na cobrança)
-- pelo mesmo motivo: alterar a política amanhã não pode reescrever o combinado
-- com quem já entrou.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ReferralDiscountKind') THEN
    CREATE TYPE "ReferralDiscountKind" AS ENUM ('PERCENT', 'FIXED');
  END IF;
END $$;

ALTER TABLE "ReferralDiscount"
  ADD COLUMN IF NOT EXISTS "kind" "ReferralDiscountKind" NOT NULL DEFAULT 'PERCENT',
  ADD COLUMN IF NOT EXISTS "amount" DECIMAL(10,2);
