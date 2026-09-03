-- Unicidade GLOBAL de email.
--
-- O login (`findByEmail`) busca o usuário só pelo email, sem tenant. Sem esta
-- constraint, o mesmo email em duas barbearias tornava indefinido em qual conta
-- a pessoa entrava e para qual conta o reset de senha era aplicado.
--
-- NULL não colide: o Postgres trata NULLs como distintos num índice único, então
-- clientes sem email (identificados por telefone) continuam podendo ser vários.
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
