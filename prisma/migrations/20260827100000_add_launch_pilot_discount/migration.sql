-- Barbearia piloto passa a pagar METADE, em vez de três meses grátis.
--
-- O mecanismo de desconto com prazo já existia para o programa de indicação:
-- valor, vencimento, a varredura que expira e o reajuste da assinatura no
-- Asaas. Duplicar isso para a promoção de lançamento significaria manter duas
-- cópias da mesma regra de expiração — e a segunda é a que ninguém lembra de
-- corrigir quando a primeira muda.
--
-- Por isso a tabela deixa de ser exclusiva de indicação: ganha `origin` para
-- dizer POR QUE o desconto existe, e `referral_id` passa a aceitar nulo, já que
-- uma piloto não veio de indicação nenhuma. O índice único continua: no
-- Postgres vários NULL não conflitam entre si, então continua valendo "uma
-- indicação gera no máximo um desconto de cada lado".

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'DiscountOrigin') THEN
    CREATE TYPE "DiscountOrigin" AS ENUM (
      'REFERRAL_REWARD',
      'REFERRED_BONUS',
      'LAUNCH_PILOT'
    );
  END IF;
END $$;

ALTER TABLE "ReferralDiscount"
  ADD COLUMN IF NOT EXISTS "origin" "DiscountOrigin" NOT NULL DEFAULT 'REFERRAL_REWARD';

ALTER TABLE "ReferralDiscount"
  ALTER COLUMN "referral_id" DROP NOT NULL;

-- As linhas que já existem são todas de indicação. As de valor fixo são o bônus
-- de quem foi indicado; as percentuais, a recompensa de quem indicou.
UPDATE "ReferralDiscount" SET "origin" = 'REFERRED_BONUS' WHERE "kind" = 'FIXED';
