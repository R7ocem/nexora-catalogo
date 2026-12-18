-- Filas comerciais não enviam mensagens por si mesmas. Habilitar só após teste do dispatcher.
BEGIN;
DO $destino$ BEGIN
 IF current_database() NOT IN ('nexora','nexora_savore_homologacao','nexora_multiempresas_homologacao') THEN RAISE EXCEPTION 'COMMERCIAL_DATABASE_RECUSADO'; END IF;
 IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='solicitacoes_orcamento' AND column_name='referencia') THEN RAISE EXCEPTION 'COMMERCIAL_QUOTE_MIGRATION_AUSENTE'; END IF;
END $destino$;
CREATE TABLE IF NOT EXISTS nexora_commercial_settings (
 empresa_id INTEGER PRIMARY KEY REFERENCES catalogo_empresas(id),
 sends_enabled BOOLEAN NOT NULL DEFAULT FALSE,
 reminder_minutes INTEGER NOT NULL DEFAULT 5 CHECK(reminder_minutes BETWEEN 1 AND 1440),
 human_quiet_minutes INTEGER NOT NULL DEFAULT 120 CHECK(human_quiet_minutes BETWEEN 1 AND 10080),
 recovery_minutes INTEGER NOT NULL DEFAULT 1440 CHECK(recovery_minutes BETWEEN 60 AND 43200)
);
ALTER TABLE solicitacoes_orcamento
 ADD COLUMN IF NOT EXISTS atendimento_iniciado_em TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS ultima_humana_em TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS silencio_ate TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS resultado_em TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS resultado_por TEXT,
 ADD COLUMN IF NOT EXISTS motivo_resultado TEXT,
 ADD COLUMN IF NOT EXISTS receita_informada NUMERIC(14,2),
 ADD COLUMN IF NOT EXISTS recuperar_em TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS recuperacao_enviada_em TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS nexora_commercial_events (
 id BIGSERIAL PRIMARY KEY,
 empresa_id INTEGER NOT NULL REFERENCES catalogo_empresas(id),
 quote_id INTEGER NOT NULL REFERENCES solicitacoes_orcamento(id),
 event_key TEXT NOT NULL,
 kind TEXT NOT NULL,
 actor TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 UNIQUE(empresa_id,event_key)
);
CREATE TABLE IF NOT EXISTS nexora_commercial_outbox (
 id BIGSERIAL PRIMARY KEY,
 empresa_id INTEGER NOT NULL REFERENCES catalogo_empresas(id),
 quote_id INTEGER NOT NULL REFERENCES solicitacoes_orcamento(id),
 kind TEXT NOT NULL CHECK(kind IN('QUOTE_ACK','QUOTE_STORE','QUOTE_REMINDER','QUOTE_RECOVERY')),
 dedupe_key TEXT NOT NULL,
 destination TEXT NOT NULL CHECK(destination ~ '^55[0-9]{10,11}$'),
 body TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'QUEUED' CHECK(status IN('QUEUED','SENDING','ACCEPTED','DELIVERED','CANCELLED','REVIEW')),
 provider_message_id TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 claimed_at TIMESTAMPTZ,
 accepted_at TIMESTAMPTZ,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 reason TEXT,
 UNIQUE(empresa_id,dedupe_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS nexora_commercial_outbox_provider_uidx ON nexora_commercial_outbox(empresa_id,provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS nexora_commercial_outbox_pending_idx ON nexora_commercial_outbox(empresa_id,status,id);
CREATE INDEX IF NOT EXISTS nexora_quote_customer_idx ON solicitacoes_orcamento(empresa_id,telefone);
COMMIT;
