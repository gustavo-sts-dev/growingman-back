-- Histórico do diálogo, no formato de `messages` da API da Anthropic.
--
-- Coluna na própria conversa em vez de tabela de mensagens: existe uma única
-- leitura possível — carregar o diálogo inteiro para montar o próximo turno — e
-- ela sempre quer tudo de uma vez. Uma tabela separada só acrescentaria um JOIN.
ALTER TABLE "AiConversation" ADD COLUMN "history" JSONB NOT NULL DEFAULT '[]';
