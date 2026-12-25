-- Registro comum de origem. Nao envia mensagens e nao habilita empresas.
BEGIN;
DO $origin$ BEGIN
 IF current_database() NOT IN ('nexora','nexora_savore_homologacao','nexora_multiempresas_homologacao') THEN RAISE EXCEPTION 'ORIGIN_DATABASE_RECUSADO'; END IF;
 IF to_regclass('public.nexora_commercial_outbox') IS NULL THEN RAISE EXCEPTION 'ORIGIN_COMMERCIAL_BASE_AUSENTE'; END IF;
END $origin$;
CREATE TABLE IF NOT EXISTS nexora_automation_intents (
 id BIGSERIAL PRIMARY KEY,
 empresa_id INTEGER NOT NULL REFERENCES catalogo_empresas(id),
 destination TEXT NOT NULL CHECK(destination ~ '^55[0-9]{10,11}$'),
 purpose TEXT NOT NULL CHECK(purpose IN ('QUOTE_ACK','QUOTE_STORE','QUOTE_REMINDER','QUOTE_RECOVERY','BOT_MENU','BOT_REPLY','BOT_HANDOFF_ACK','STORE_NOTICE','ORDER_STATUS')),
 source_key TEXT NOT NULL CHECK(length(source_key) BETWEEN 1 AND 256),
 commercial_outbox_id BIGINT REFERENCES nexora_commercial_outbox(id),
 status TEXT NOT NULL DEFAULT 'SENDING' CHECK(status IN ('SENDING','ACCEPTED','REVIEW','CANCELLED')),
 provider_message_id TEXT CHECK(provider_message_id IS NULL OR length(provider_message_id) BETWEEN 1 AND 256),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 reason TEXT,
 UNIQUE(empresa_id,source_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS nexora_automation_provider_uidx ON nexora_automation_intents(empresa_id,provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS nexora_automation_destination_idx ON nexora_automation_intents(empresa_id,destination,status);
CREATE TABLE IF NOT EXISTS nexora_outgoing_observations (
 empresa_id INTEGER NOT NULL REFERENCES catalogo_empresas(id),
 message_id TEXT NOT NULL CHECK(length(message_id) BETWEEN 1 AND 256),
 destination TEXT NOT NULL CHECK(destination ~ '^55[0-9]{10,11}$'),
 occurred_at TIMESTAMPTZ NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('PENDING','AUTOMATED','HUMAN')),
 quiet_until TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 resolved_at TIMESTAMPTZ,
 PRIMARY KEY(empresa_id,message_id),
 CHECK((status='HUMAN')=(quiet_until IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS nexora_outgoing_destination_idx ON nexora_outgoing_observations(empresa_id,destination,status);
CREATE OR REPLACE FUNCTION nexora_outgoing_origin_pending(p_company INTEGER,p_aliases TEXT[],p_ignore_intent BIGINT DEFAULT NULL,p_ignore_outbox BIGINT DEFAULT NULL)
RETURNS BOOLEAN LANGUAGE SQL STABLE AS $pending$
 SELECT EXISTS(SELECT 1 FROM nexora_automation_intents WHERE empresa_id=p_company AND destination=ANY(p_aliases) AND status IN ('SENDING','REVIEW') AND id IS DISTINCT FROM p_ignore_intent)
 OR EXISTS(SELECT 1 FROM nexora_commercial_outbox WHERE empresa_id=p_company AND destination=ANY(p_aliases) AND status IN ('SENDING','REVIEW') AND id IS DISTINCT FROM p_ignore_outbox)
 OR EXISTS(SELECT 1 FROM nexora_outgoing_observations WHERE empresa_id=p_company AND destination=ANY(p_aliases) AND status='PENDING');
$pending$;
COMMIT;
