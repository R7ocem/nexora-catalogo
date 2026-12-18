-- Nexora v12. Revisao LOCAL: aplicar somente apos backup e teste isolado.
-- Requer as quatro tabelas do SQL 019. Nao reaplica nem apaga o 019.
BEGIN;

ALTER TABLE n8n_conversations
  ADD COLUMN IF NOT EXISTS processing_owner TEXT,
  ADD COLUMN IF NOT EXISTS processing_message_id TEXT,
  ADD COLUMN IF NOT EXISTS processing_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_menu_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS n8n_guard_inbox (
  seq BIGSERIAL UNIQUE NOT NULL,
  business_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  session_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'QUEUED'
    CHECK (status IN ('QUEUED','PROCESSING','DONE','IGNORED','REVIEW')),
  owner TEXT,
  reason TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '48 hours'),
  PRIMARY KEY (business_id, message_id)
);
CREATE INDEX IF NOT EXISTS n8n_guard_inbox_queue_idx
  ON n8n_guard_inbox (business_id, customer_phone, seq)
  WHERE status IN ('QUEUED','PROCESSING','REVIEW');

-- Uma transacao curta por chamada; bloqueio de linha serializa as decisoes.
-- O prazo NAO autoriza outra execucao a roubar o processamento em andamento.
-- Apos prazo/falha, REVIEW exige inspecao; nao repetir envio de resultado incerto.
CREATE OR REPLACE FUNCTION nexora_guard_enter(p JSONB, p_owner TEXT)
RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE
  b TEXT := p->>'business_id';
  phone TEXT := p->>'numero';
  mid TEXT := p->>'message_id';
  sid TEXT := p->>'session_id';
  inst TEXT := p->>'raw_instance';
  txt TEXT := lower(btrim(COALESCE(p->>'mensagem','')));
  cmd BOOLEAN := COALESCE((p->>'store_authorized')::boolean,false);
  is_self BOOLEAN := COALESCE((p->>'fromMe')::boolean,false);
  c n8n_conversations%ROWTYPE;
  msg n8n_guard_inbox%ROWTYPE;
  act TEXT;
  legacy_human BOOLEAN;
  event_name TEXT := lower(replace(COALESCE(p->>'event_type',''), '_', '.'));
  expired_owner TEXT;
BEGIN
  IF NULLIF(p_owner,'') IS NULL THEN RAISE EXCEPTION 'missing_execution_owner'; END IF;
  IF NULLIF(b,'') IS NULL OR COALESCE(phone,'') !~ '^[0-9]{10,15}$'
     OR NULLIF(sid,'') IS NULL OR NULLIF(inst,'') IS NULL THEN
    act := 'IGNORE_INVALID_IDENTITY';
  ELSIF NOT EXISTS (
    SELECT 1 FROM catalogo_empresas e
    WHERE e.id::text = b AND e.slug = p->>'company'
      AND NULLIF(btrim(e.n8n_instance),'') = inst
      AND inst = p->>'evolution_instance'
  ) THEN
    RAISE EXCEPTION 'business_instance_mismatch';
  ELSIF COALESCE((p->>'source_verified')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'unverified_webhook_source';
  ELSIF COALESCE((p->>'is_direct_message')::boolean,false) IS NOT TRUE THEN
    act := 'IGNORE_NON_DIRECT_MESSAGE';
  ELSIF event_name NOT IN ('messages.upsert','') THEN
    act := 'IGNORE_SYSTEM_EVENT';
  ELSIF is_self AND NOT cmd THEN
    act := 'IGNORE_FROM_ME';
  ELSIF COALESCE((p->>'has_supported_message')::boolean,false) IS NOT TRUE THEN
    act := 'IGNORE_UNSUPPORTED_MESSAGE';
  ELSIF NULLIF(mid,'') IS NULL THEN
    -- Sem ID estavel nao enviar, pois nao e possivel deduplicar com seguranca.
    act := 'IGNORE_MISSING_MESSAGE_ID';
  END IF;
  IF act IS NOT NULL THEN
    RETURN jsonb_build_object('original_json',p,'session_guard',jsonb_build_object(
      'action',act,'should_process',false,'is_store_command',false),'conversation','{}'::jsonb);
  END IF;

  SELECT COALESCE(bool_or(COALESCE(m.precisa_humano,false)
      OR m.lead_stage = 'aguardando_atendimento_humano'), false)
    INTO legacy_human FROM memoria_comercial m WHERE m.session_id = sid
      AND m.company IN (p->>'company',inst);
  INSERT INTO n8n_conversations (business_id,business_slug,customer_phone,session_id,
    mode,state,bot_enabled,human_since,handoff_reason)
  VALUES (b,p->>'company',phone,sid,
    CASE WHEN legacy_human THEN 'HUMAN' ELSE 'BOT' END,
    CASE WHEN legacy_human THEN 'HUMAN' ELSE 'NEW' END,
    NOT legacy_human,CASE WHEN legacy_human THEN NOW() END,
    CASE WHEN legacy_human THEN 'LEGACY_MEMORY' END)
  ON CONFLICT (business_id,customer_phone) DO NOTHING;
  SELECT * INTO c FROM n8n_conversations
    WHERE business_id = b AND customer_phone = phone FOR UPDATE;

  -- TTL apenas para decisoes concluidas; nunca apagar pendencias ou falhas.
  DELETE FROM n8n_guard_inbox WHERE business_id=b AND message_id=mid
    AND status IN ('DONE','IGNORED') AND expires_at < NOW();
  INSERT INTO n8n_guard_inbox (business_id,message_id,customer_phone,session_id,payload)
    VALUES (b,mid,phone,sid,jsonb_build_object('mensagem',p->>'mensagem_original',
      'tipo_mensagem',p->>'tipo_mensagem','raw_instance',inst,'company',p->>'company',
      'store_authorized',cmd,'fromMe',is_self))
    ON CONFLICT (business_id,message_id) DO NOTHING;
  SELECT * INTO msg FROM n8n_guard_inbox WHERE business_id=b AND message_id=mid;
  IF msg.customer_phone <> phone THEN
    RAISE EXCEPTION 'message_id_identity_collision';
  END IF;

  IF c.processing_owner IS NOT NULL AND c.processing_until < NOW() THEN
    expired_owner := c.processing_owner;
    UPDATE n8n_guard_inbox SET status='REVIEW',reason='PROCESSING_TIMEOUT',updated_at=NOW()
      WHERE business_id=b AND message_id=c.processing_message_id AND status='PROCESSING';
    -- Manter proprietario: um worker antigo pode ainda estar vivo.
  END IF;
  IF msg.status IN ('DONE','IGNORED') THEN
    act := 'IGNORE_DUPLICATE';
  ELSIF msg.status IN ('PROCESSING','REVIEW') THEN
    act := CASE WHEN msg.status='REVIEW' OR expired_owner IS NOT NULL
      THEN 'REQUIRES_REVIEW' ELSE 'IGNORE_IN_FLIGHT' END;
  ELSIF c.processing_owner IS NOT NULL THEN
    act := CASE WHEN expired_owner IS NOT NULL OR EXISTS (
      SELECT 1 FROM n8n_guard_inbox WHERE business_id=b
        AND message_id=c.processing_message_id AND status='REVIEW')
      THEN 'REQUIRES_REVIEW' ELSE 'WAIT' END;
  ELSIF EXISTS (SELECT 1 FROM n8n_guard_inbox WHERE business_id=b
      AND customer_phone=phone AND seq < msg.seq
      AND status IN ('QUEUED','PROCESSING','REVIEW')) THEN
    act := 'WAIT';
  ELSIF NOT cmd AND (c.mode='HUMAN' OR NOT c.bot_enabled OR legacy_human) THEN
    act := CASE WHEN c.mode='HUMAN' OR legacy_human THEN 'IGNORE_HUMAN_MODE'
      ELSE 'IGNORE_BOT_DISABLED' END;
    IF legacy_human AND c.mode <> 'HUMAN' THEN
      UPDATE n8n_conversations SET mode='HUMAN',state='HUMAN',bot_enabled=false,
        human_since=COALESCE(human_since,NOW()),handoff_reason='LEGACY_MEMORY',updated_at=NOW()
        WHERE id=c.id RETURNING * INTO c;
    END IF;
  ELSIF NOT cmd AND txt IN ('oi','ola','olá','menu','inicio','início','bom dia','boa tarde','boa noite')
      AND c.state='AWAITING_MENU' AND c.last_menu_at > NOW()-INTERVAL '5 minutes' THEN
    act := 'IGNORE_RECENT_MENU';
  ELSE
    act := 'PROCESS';
    UPDATE n8n_conversations SET processing_owner=p_owner,processing_message_id=mid,
      processing_until=NOW()+INTERVAL '5 minutes',session_id=sid,
      last_activity_at=NOW(),last_customer_message_at=CASE WHEN NOT is_self THEN NOW()
        ELSE last_customer_message_at END,updated_at=NOW()
      WHERE id=c.id RETURNING * INTO c;
    UPDATE n8n_guard_inbox SET status='PROCESSING',owner=p_owner,reason=NULL,updated_at=NOW()
      WHERE business_id=b AND message_id=mid;
  END IF;
  IF act LIKE 'IGNORE_%' AND act NOT IN ('IGNORE_DUPLICATE','IGNORE_IN_FLIGHT') THEN
    UPDATE n8n_guard_inbox SET status='IGNORED',reason=act,updated_at=NOW()
      WHERE business_id=b AND message_id=mid;
  END IF;
  IF act='WAIT' AND msg.created_at < NOW()-INTERVAL '5 minutes' THEN
    act := 'REQUIRES_REVIEW';
    UPDATE n8n_guard_inbox SET status='REVIEW',reason='QUEUE_TIMEOUT',updated_at=NOW()
      WHERE business_id=b AND message_id=mid;
  END IF;
  IF act NOT IN ('WAIT','IGNORE_DUPLICATE','IGNORE_IN_FLIGHT') THEN
    INSERT INTO n8n_conversation_events (business_id,customer_phone,session_id,event_name,message_id,details)
      VALUES (b,phone,sid,act,mid,jsonb_build_object('owner',p_owner,'mode',c.mode));
  END IF;
  RETURN jsonb_build_object('original_json',p,'session_guard',jsonb_build_object(
    'action',act,'should_process',act='PROCESS','is_store_command',cmd,
    'owner',p_owner,'message_id',mid),'conversation',jsonb_build_object(
    'business_id',b,'customer_phone',phone,'session_id',sid,
    'mode',c.mode,'state',c.state,'bot_enabled',c.bot_enabled));
END $$;

CREATE OR REPLACE FUNCTION nexora_guard_handoff(p JSONB, p_owner TEXT)
RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE c n8n_conversations%ROWTYPE;
BEGIN
  SELECT * INTO c FROM n8n_conversations WHERE business_id=p->>'business_id'
    AND customer_phone=p->>'numero' FOR UPDATE;
  IF NOT FOUND OR c.processing_owner IS DISTINCT FROM p_owner
      OR c.processing_message_id IS DISTINCT FROM p->>'message_id' THEN
    RAISE EXCEPTION 'handoff_owner_mismatch';
  END IF;
  UPDATE n8n_conversations SET mode='HUMAN',state='HUMAN',bot_enabled=false,
    human_since=COALESCE(human_since,NOW()),handoff_reason=COALESCE(p->>'motivo_atendimento','CUSTOMER_REQUEST'),
    expires_at=NULL,updated_at=NOW() WHERE id=c.id;
  INSERT INTO n8n_conversation_events (business_id,customer_phone,session_id,event_name,message_id,details)
    VALUES (c.business_id,c.customer_phone,c.session_id,'HUMAN_ACTIVATED',p->>'message_id',
      jsonb_build_object('owner',p_owner));
  RETURN p || jsonb_build_object('conversation',jsonb_build_object('mode','HUMAN','state','HUMAN','bot_enabled',false));
END $$;

CREATE OR REPLACE FUNCTION nexora_guard_finish(p_owner TEXT, p_action TEXT, p_menu BOOLEAN DEFAULT false)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE c n8n_conversations%ROWTYPE;
BEGIN
  SELECT * INTO c FROM n8n_conversations WHERE processing_owner=p_owner FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_action='DONE' THEN
    UPDATE n8n_guard_inbox SET status='DONE',reason=NULL,updated_at=NOW(),expires_at=NOW()+INTERVAL '48 hours'
      WHERE business_id=c.business_id AND message_id=c.processing_message_id AND owner=p_owner;
    UPDATE n8n_conversations SET processing_owner=NULL,processing_message_id=NULL,processing_until=NULL,
      state=CASE WHEN mode='HUMAN' THEN 'HUMAN' WHEN p_menu THEN 'AWAITING_MENU' ELSE 'ORDER' END,
      last_menu_at=CASE WHEN p_menu THEN NOW() ELSE last_menu_at END,updated_at=NOW()
      WHERE id=c.id;
  ELSE
    UPDATE n8n_guard_inbox SET status='REVIEW',reason='EXECUTION_ERROR',updated_at=NOW()
      WHERE business_id=c.business_id AND message_id=c.processing_message_id AND owner=p_owner;
    -- Nao liberar: efeitos externos podem ter acontecido antes da falha.
  END IF;
  INSERT INTO n8n_conversation_events (business_id,customer_phone,session_id,event_name,message_id,details)
    VALUES (c.business_id,c.customer_phone,c.session_id,
      CASE WHEN p_action='DONE' THEN 'PROCESSING_DONE' ELSE 'REQUIRES_REVIEW' END,
      c.processing_message_id,jsonb_build_object('owner',p_owner));
  RETURN true;
END $$;

COMMIT;
