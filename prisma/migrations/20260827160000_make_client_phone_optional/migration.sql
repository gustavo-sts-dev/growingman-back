-- Telefone deixa de ser obrigatório: o balcão atende quem chega sem número.
--
-- O índice @@unique([tenant_id, phone]) continua valendo. No Postgres, NULLs são
-- distintos entre si por padrão, então vários clientes sem telefone convivem sob
-- a mesma restrição — o que seria impossível com um placeholder inventado.
--
-- Consequência assumida: quem não tem telefone não consegue entrar em
-- "Meus agendamentos" (o login do cliente é por PIN via WhatsApp). É o mesmo
-- que já acontece hoje com quem não deixa contato.
ALTER TABLE "User" ALTER COLUMN "phone" DROP NOT NULL;
