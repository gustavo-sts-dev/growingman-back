-- Medição de mensagens e conversas de IA.
--
-- Até aqui o sistema não contava nada: não havia como responder quantas
-- mensagens uma barbearia manda por mês (base para precificar) nem se o lembrete
-- de um cliente específico saiu (primeira pergunta de todo suporte).

-- Cota de conversas de IA por mês. Default 0 = agente desligado, então a coluna
-- nasce sem ligar nada para ninguém.
ALTER TABLE "Tenant" ADD COLUMN "ai_monthly_quota" INTEGER NOT NULL DEFAULT 0;

-- Uma linha por mensagem enviada. Sem telefone do destinatário e sem o texto:
-- a finalidade é contagem e diagnóstico, que não precisam de dado pessoal.
CREATE TABLE "WhatsappMessageLog" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "category" VARCHAR(20) NOT NULL,
    "origin" VARCHAR(10) NOT NULL,
    "sent" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WhatsappMessageLog_pkey" PRIMARY KEY ("id")
);

-- Uma linha por CONVERSA — a unidade cobrada, e a que o custo do modelo segue.
CREATE TABLE "AiConversation" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "client_phone" VARCHAR(20) NOT NULL,
    "turns" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "converted" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AiConversation_pkey" PRIMARY KEY ("id")
);

-- Os dois índices servem à mesma consulta: contar/listar por tenant num período.
-- É o que a cota faz a cada mensagem recebida, então precisa ser barato.
CREATE INDEX "WhatsappMessageLog_tenant_id_created_at_idx" ON "WhatsappMessageLog"("tenant_id", "created_at");
CREATE INDEX "AiConversation_tenant_id_created_at_idx" ON "AiConversation"("tenant_id", "created_at");

ALTER TABLE "WhatsappMessageLog" ADD CONSTRAINT "WhatsappMessageLog_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AiConversation" ADD CONSTRAINT "AiConversation_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
