CREATE TABLE IF NOT EXISTS n8n_conversations (
  id BIGSERIAL PRIMARY KEY,
  business_id TEXT NOT NULL,
  business_slug TEXT,
  customer_phone TEXT NOT NULL,
  session_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'BOT',
  state TEXT NOT NULL DEFAULT 'NEW',
  bot_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  handoff_reason TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_customer_message_at TIMESTAMPTZ,
  last_bot_message_at TIMESTAMPTZ,
  human_since TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT n8n_conversations_mode_check CHECK (mode IN ('BOT', 'HUMAN')),
  CONSTRAINT n8n_conversations_state_check CHECK (state IN ('NEW', 'AWAITING_MENU', 'CATALOG', 'ORDER', 'HUMAN', 'IDLE', 'CLOSED'))
);

CREATE UNIQUE INDEX IF NOT EXISTS n8n_conversations_business_phone_idx
  ON n8n_conversations (business_id, customer_phone);

CREATE INDEX IF NOT EXISTS n8n_conversations_session_idx
  ON n8n_conversations (session_id);

CREATE INDEX IF NOT EXISTS n8n_conversations_mode_state_idx
  ON n8n_conversations (business_id, mode, state);

CREATE TABLE IF NOT EXISTS n8n_processed_messages (
  message_id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  customer_phone TEXT,
  session_id TEXT,
  event_type TEXT,
  event_status TEXT,
  direction TEXT,
  raw_instance TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '48 hours')
);

CREATE INDEX IF NOT EXISTS n8n_processed_messages_expires_idx
  ON n8n_processed_messages (expires_at);

CREATE TABLE IF NOT EXISTS n8n_conversation_events (
  id BIGSERIAL PRIMARY KEY,
  business_id TEXT NOT NULL,
  customer_phone TEXT,
  session_id TEXT,
  event_name TEXT NOT NULL,
  message_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS n8n_conversation_events_lookup_idx
  ON n8n_conversation_events (business_id, customer_phone, created_at DESC);

CREATE TABLE IF NOT EXISTS n8n_conversation_locks (
  lock_key TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  owner TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS n8n_conversation_locks_expires_idx
  ON n8n_conversation_locks (expires_at);
