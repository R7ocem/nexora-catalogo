-- Candidato: reconciliar somente pausas comerciais vencidas. Nao envia mensagens.
-- Aplicar apos backup e validacao integrada; o receptor precisa chamar este wrapper.
BEGIN;
DO $guard_schema$ BEGIN
 IF current_database() NOT IN ('nexora','nexora_savore_homologacao','nexora_multiempresas_homologacao') THEN
  RAISE EXCEPTION 'COMMERCIAL_GUARD_DATABASE_RECUSADO';
 END IF;
 IF to_regprocedure('public.nexora_guard_enter(jsonb,text)') IS NULL
  OR to_regclass('public.memoria_comercial') IS NULL
  OR to_regclass('public.solicitacoes_orcamento') IS NULL
  OR to_regclass('public.nexora_commercial_outbox') IS NULL THEN
  RAISE EXCEPTION 'COMMERCIAL_GUARD_BASE_AUSENTE';
 END IF;
END $guard_schema$;

CREATE OR REPLACE FUNCTION nexora_guard_enter_commercial(p JSONB,p_owner TEXT)
RETURNS JSONB LANGUAGE plpgsql AS $commercial_guard$
DECLARE
 c n8n_conversations%ROWTYPE;
 company_id INTEGER;
 company_slug TEXT;
 instance_name TEXT;
 customer TEXT := p->>'numero';
 aliases TEXT[];
 last_human TIMESTAMPTZ;
 quiet_until TIMESTAMPTZ;
 quiet_minutes INTEGER;
 conversation_exists BOOLEAN;
 memory_count INTEGER := 0;
 conversation_count INTEGER := 0;
 result JSONB;
 origin_uncertain BOOLEAN := false;
BEGIN
 -- O Guard original continua decidindo erros, comandos, dedupe e locks.
 -- Nenhuma reconciliacao pode preceder a validacao da identidade da entrada.
 IF NULLIF(p_owner,'') IS NULL THEN RAISE EXCEPTION 'missing_execution_owner'; END IF;
 IF coalesce((p->>'store_authorized')::boolean,false)
  OR coalesce((p->>'fromMe')::boolean,false)
  OR NOT coalesce((p->>'source_verified')::boolean,false)
  OR NOT coalesce((p->>'is_direct_message')::boolean,false)
  OR NOT coalesce((p->>'has_supported_message')::boolean,false)
  OR lower(replace(coalesce(p->>'event_type',''),'_','.')) <> 'messages.upsert'
  OR customer IS NULL OR customer !~ '^55[0-9]{10,11}$'
  OR NULLIF(p->>'message_id','') IS NULL
  OR p->>'session_id' IS DISTINCT FROM customer||'_'||(p->>'raw_instance') THEN
  RETURN nexora_guard_enter(p,p_owner);
 END IF;

 -- Mesmo lock usado pelo observador comercial: nao liberar em paralelo ao atendimento.
 SELECT e.id,e.slug,e.n8n_instance INTO company_id,company_slug,instance_name
 FROM catalogo_empresas e WHERE e.id::text=p->>'business_id'
  AND e.slug=p->>'company' AND e.n8n_instance=p->>'raw_instance'
  AND e.n8n_instance=p->>'evolution_instance' AND e.ativo AND NOT coalesce(e.bloqueado,false)
 FOR UPDATE;
 IF NOT FOUND THEN RETURN nexora_guard_enter(p,p_owner); END IF;

 aliases := ARRAY[customer];
 IF customer ~ '^55[0-9]{2}9[6-9][0-9]{7}$' THEN
  aliases := array_append(aliases,substring(customer FROM 1 FOR 4)||substring(customer FROM 6));
 ELSIF customer ~ '^55[0-9]{2}[6-9][0-9]{7}$' THEN
  aliases := array_append(aliases,substring(customer FROM 1 FOR 4)||'9'||substring(customer FROM 5));
 END IF;
 SELECT max(q.ultima_humana_em),max(q.silencio_ate) INTO last_human,quiet_until
 FROM solicitacoes_orcamento q WHERE q.empresa_id=company_id AND q.telefone=ANY(aliases);

 -- A migracao de origem e exigida no novo deployment; manter compatibilidade com o Guard legado.
 IF to_regprocedure('public.nexora_outgoing_origin_pending(integer,text[],bigint,bigint)') IS NOT NULL THEN
  EXECUTE 'SELECT nexora_outgoing_origin_pending($1,$2,NULL,NULL)' INTO origin_uncertain USING company_id,aliases;
  EXECUTE 'SELECT greatest($1,max(occurred_at)),greatest($2,max(quiet_until)) FROM nexora_outgoing_observations WHERE empresa_id=$3 AND destination=ANY($4) AND status=''HUMAN'''
   INTO last_human,quiet_until USING last_human,quiet_until,company_id,aliases;
 END IF;

 IF quiet_until>now() OR origin_uncertain THEN
  -- Revalidacao local se uma resposta humana chegou depois da consulta HTTP.
  -- Uma mensagem ainda na fila nao pode bloquear a conversa depois do prazo.
  -- Nunca alterar PROCESSING/REVIEW nem o trabalho de outro proprietario.
  UPDATE n8n_guard_inbox SET status='IGNORED',reason=CASE WHEN origin_uncertain THEN 'OUTGOING_ORIGIN_UNCERTAIN' ELSE 'COMMERCIAL_HUMAN_ACTIVE' END,
   updated_at=now(),expires_at=now()+interval '48 hours'
  WHERE business_id=company_id::text AND customer_phone=customer
   AND session_id=p->>'session_id' AND message_id=p->>'message_id'
   AND status='QUEUED' AND owner IS NULL;
  RETURN jsonb_build_object('original_json',p,'session_guard',jsonb_build_object(
   'action','IGNORE_HUMAN_MODE','should_process',false,'is_store_command',false),
   'conversation',jsonb_build_object('mode','HUMAN','state','HUMAN','bot_enabled',false),
   'commercial_resume_applied',false);
 END IF;
 SELECT coalesce(s.human_quiet_minutes,120) INTO quiet_minutes
 FROM (SELECT company_id AS id) x LEFT JOIN nexora_commercial_settings s ON s.empresa_id=x.id;
 IF last_human IS NULL OR last_human>now() OR quiet_until IS NULL
  OR quiet_until<last_human+make_interval(mins=>quiet_minutes) THEN
  RETURN nexora_guard_enter(p,p_owner);
 END IF;
 -- Resultado incerto ou trabalho pendente exige revisao, mesmo apos duas horas.
 IF EXISTS(SELECT 1 FROM nexora_commercial_outbox o WHERE o.empresa_id=company_id
  AND o.destination=ANY(aliases) AND o.status IN('SENDING','REVIEW'))
  OR EXISTS(SELECT 1 FROM n8n_guard_inbox i WHERE i.business_id=company_id::text
   AND i.customer_phone=ANY(aliases) AND i.status IN('QUEUED','PROCESSING','REVIEW')
   AND NOT(i.message_id=p->>'message_id' AND i.status='QUEUED' AND i.owner IS NULL)) THEN
  RETURN nexora_guard_enter(p,p_owner);
 END IF;

 SELECT * INTO c FROM n8n_conversations WHERE business_id=company_id::text
  AND customer_phone=customer FOR UPDATE;
 conversation_exists := FOUND;
 IF conversation_exists AND (c.session_id IS DISTINCT FROM p->>'session_id'
  OR c.processing_owner IS NOT NULL OR c.mode='BOT' AND NOT c.bot_enabled
  OR c.mode='HUMAN' AND (c.updated_at>last_human OR c.human_since>last_human)) THEN
  RETURN nexora_guard_enter(p,p_owner);
 END IF;
 -- Uma solicitacao humana mais recente nunca e desfeita por um prazo antigo.
 PERFORM 1 FROM memoria_comercial m WHERE m.session_id=p->>'session_id'
  AND m.company IN(company_slug,instance_name) FOR UPDATE;
 IF EXISTS(SELECT 1 FROM memoria_comercial m WHERE m.session_id=p->>'session_id'
  AND m.company IN(company_slug,instance_name)
  AND (coalesce(m.precisa_humano,false) OR m.lead_stage='aguardando_atendimento_humano')
  AND m.updated_at AT TIME ZONE current_setting('TimeZone')>last_human) THEN
  RETURN nexora_guard_enter(p,p_owner);
 END IF;

 UPDATE memoria_comercial m SET precisa_humano=false,
  lead_stage=CASE WHEN m.lead_stage='aguardando_atendimento_humano' THEN
   CASE WHEN EXISTS(SELECT 1 FROM pedidos o WHERE o.company=company_slug
    AND o.pedido_id=m.pedido_id AND o.status='confirmado')
    THEN 'aguardando_aceite_loja' ELSE 'menu_principal' END ELSE m.lead_stage END,
  updated_at=now()
 WHERE m.session_id=p->>'session_id' AND m.company IN(company_slug,instance_name)
  AND (coalesce(m.precisa_humano,false) OR m.lead_stage='aguardando_atendimento_humano');
 GET DIAGNOSTICS memory_count=ROW_COUNT;
 IF conversation_exists AND c.mode='HUMAN' THEN
  UPDATE n8n_conversations SET mode='BOT',state='IDLE',bot_enabled=true,
   handoff_reason=NULL,human_since=NULL,expires_at=NULL,updated_at=now() WHERE id=c.id;
  GET DIAGNOSTICS conversation_count=ROW_COUNT;
 END IF;
 IF memory_count+conversation_count>0 THEN
  INSERT INTO n8n_conversation_events(business_id,customer_phone,session_id,event_name,message_id,details)
  VALUES(company_id::text,customer,p->>'session_id','COMMERCIAL_HUMAN_QUIET_EXPIRED',p->>'message_id',
   jsonb_build_object('last_human_at',last_human,'quiet_until',quiet_until));
 END IF;
 result := nexora_guard_enter(p,p_owner);
 RETURN result||jsonb_build_object('commercial_resume_applied',memory_count+conversation_count>0);
END $commercial_guard$;
COMMIT;
