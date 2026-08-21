-- LGPD Fase 0: `lgpd_consent_at` passa a ser opcional.
--
-- A coluna era NOT NULL e recebia `new Date()` em toda criação de usuário, sem
-- que ninguém jamais fosse perguntado. Isso registrava um consentimento que não
-- existiu — pior do que não ter o campo: campo vazio é lacuna, campo preenchido
-- é prova documental de algo que não aconteceu.
--
-- A partir daqui o campo só é escrito quando houver consentimento de verdade,
-- para as finalidades em que ele é a base legal (contato promocional). O
-- agendamento não depende disto: a base ali é execução de contrato (Art. 7º, V).
--
-- Os valores JÁ GRAVADOS continuam onde estão. Limpá-los é decisão de negócio
-- (mexe em dado de produção) e está documentada no roadmap para ser feita à
-- parte, conscientemente.

ALTER TABLE "User" ALTER COLUMN "lgpd_consent_at" DROP NOT NULL;
