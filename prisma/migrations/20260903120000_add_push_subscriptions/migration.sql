-- Web Push do painel (PWA): guarda a inscrição de cada navegador/dispositivo de
-- admins e barbeiros. O disparo de agendamento (criação e cancelamento pelo
-- cliente) manda a notificação para todas as inscrições dos destinatários.
--
-- `endpoint` é UNIQUE: o navegador reinscreve com o mesmo endpoint quando as
-- chaves rotacionam, e o upsert atualiza a linha em vez de acumular duplicatas.

CREATE TABLE IF NOT EXISTS "PushSubscription" (
  "id"         UUID NOT NULL DEFAULT uuid_generate_v4(),
  "tenant_id"  UUID NOT NULL,
  "user_id"    UUID NOT NULL,
  "endpoint"   TEXT NOT NULL,
  "p256dh"     TEXT NOT NULL,
  "auth"       TEXT NOT NULL,
  "user_agent" VARCHAR(512),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PushSubscription_endpoint_key"
  ON "PushSubscription"("endpoint");
CREATE INDEX IF NOT EXISTS "PushSubscription_tenant_id_idx"
  ON "PushSubscription"("tenant_id");
CREATE INDEX IF NOT EXISTS "PushSubscription_user_id_idx"
  ON "PushSubscription"("user_id");

ALTER TABLE "PushSubscription"
  ADD CONSTRAINT "PushSubscription_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PushSubscription"
  ADD CONSTRAINT "PushSubscription_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
