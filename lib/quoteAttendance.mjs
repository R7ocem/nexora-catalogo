import {originPending,reserveAutomationOrigin,recordOutgoingOrigin,finishAutomationOrigin,cancelAutomationOrigin,resolvePendingHumans,reviewStaleAutomationOrigins} from './automatedMessageOrigin.mjs';
// Todas as operações são locais ao PostgreSQL, na transação do chamador.
// Somente um dispatcher separado pode efetuar HTTP, depois de claim persistido.
import {empresaHomologacao} from './homologacaoRuntime.mjs';
const terminal = new Set(['sem_venda','venda_registrada']);
const phone = value => {
 let p=String(value||'').replace(/\D/g,''); if(p.length===10||p.length===11)p='55'+p;
 if(!/^55\d{10,11}$/.test(p))throw Error('commercial_invalid_phone'); return p;
};
// WhatsApp pode devolver o celular brasileiro sem o nono dígito.
export function commercialPhoneAliases(value){
 const p=phone(value),aliases=[p];
 if(/^55\d{2}9[6-9]\d{7}$/.test(p))aliases.push(p.slice(0,4)+p.slice(5));
 else if(/^55\d{2}[6-9]\d{7}$/.test(p))aliases.push(p.slice(0,4)+'9'+p.slice(4));
 return aliases;
}
const instant = value => { const d=new Date(value);if(!Number.isFinite(d.getTime()))throw Error('commercial_invalid_time');return d; };
const addMinutes = (date,minutes) => new Date(instant(date).getTime()+minutes*60000);
const summary = q => (Array.isArray(q.itens)?q.itens:[]).map(i=>`${i.quantidade}x ${i.nome_produto}${Object.keys(i.variacoes_escolhidas||{}).length?' ('+Object.entries(i.variacoes_escolhidas).map(([k,v])=>`${k}: ${v}`).join(', ')+')':''}`).join('\n');
async function settings(client,companyId){
 await client.query('INSERT INTO nexora_commercial_settings(empresa_id) VALUES($1) ON CONFLICT DO NOTHING',[companyId]);
 return (await client.query('SELECT * FROM nexora_commercial_settings WHERE empresa_id=$1',[companyId])).rows[0];
}
async function lockCompany(client,id){
 const c=(await client.query('SELECT id,slug,nome,n8n_instance,n8n_kitchen_whatsapp,whatsapp,ativo,bloqueado FROM catalogo_empresas WHERE id=$1 FOR UPDATE',[id])).rows[0];
 if(!c||!c.ativo||c.bloqueado)throw Error('commercial_company_unavailable');return empresaHomologacao(c);
}
async function lockQuote(client,companyId,reference){
 const q=(await client.query("SELECT *,criado_em AT TIME ZONE current_setting('TimeZone') AS recebido_em FROM solicitacoes_orcamento WHERE empresa_id=$1 AND referencia=$2 FOR UPDATE",[companyId,reference])).rows[0];
 if(!q)throw Error('commercial_quote_not_found');return q;
}
async function event(client,q,key,kind,actor,now){
 return (await client.query('INSERT INTO nexora_commercial_events(empresa_id,quote_id,event_key,kind,actor,created_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id',[q.empresa_id,q.id,key,kind,actor,now])).rows.length>0;
}
async function queue(client,q,kind,dedupe,destination,body,now){
 return (await client.query(`INSERT INTO nexora_commercial_outbox(empresa_id,quote_id,kind,dedupe_key,destination,body,created_at,updated_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$7) ON CONFLICT DO NOTHING RETURNING id`,[q.empresa_id,q.id,kind,dedupe,phone(destination),body,now])).rows[0]?.id;
}
async function cancelQueued(client,q,kinds,reason,now){
 await client.query("UPDATE nexora_commercial_outbox SET status='CANCELLED',reason=$4,updated_at=$5 WHERE empresa_id=$1 AND quote_id=$2 AND kind=ANY($3::text[]) AND status='QUEUED'",[q.empresa_id,q.id,kinds,reason,now]);
}
export async function prepareQuoteMessages(client,companyId,reference,now=new Date()){
 const c=await lockCompany(client,companyId),q=await lockQuote(client,companyId,reference);await settings(client,companyId);
 if(q.status!=='novo')return;
 await queue(client,q,'QUOTE_ACK',reference+':ack',q.telefone,
 `Recebemos sua solicitação de orçamento. Nossa equipe vai analisar e retornará por aqui assim que possível.\nReferência: ${reference}\nO valor final será confirmado pela equipe; esta solicitação não confirma uma compra.`,now);
 await queue(client,q,'QUOTE_STORE',reference+':store',c.n8n_kitchen_whatsapp||c.whatsapp,
 `NOVA SOLICITAÇÃO DE ORÇAMENTO\n${reference}\nCliente: ${q.cliente}\n${summary(q)}\nAtender: https://wa.me/${phone(q.telefone)}\nO cliente aguarda o primeiro retorno.`,now);
}
// O adaptador autenticado deve resolver a instância no banco, rejeitar grupos e fromMe falso.
// MIDs enviados automaticamente devem estar registrados nesta outbox antes de liberar novos envios.
async function applyHumanObservation(client,c,input,occurred,now){
 const destination=phone(input.customerPhone),cfg=await settings(client,c.id);
 const quotes=(await client.query("SELECT *,criado_em AT TIME ZONE current_setting('TimeZone') AS recebido_em FROM solicitacoes_orcamento WHERE empresa_id=$1 AND telefone=ANY($2::text[]) AND referencia IS NOT NULL FOR UPDATE",[c.id,commercialPhoneAliases(destination)])).rows;
 for(const q of quotes){
  if(!await event(client,q,'staff:'+input.messageId+':'+q.id,'HUMAN_MESSAGE','whatsapp_company',occurred))continue;
  // Uma entrega atrasada nunca encurta o silêncio ou reabre uma perda posterior.
  if(occurred.getTime()+999<new Date(q.recebido_em).getTime()||(q.ultima_humana_em&&occurred<=new Date(q.ultima_humana_em))||(q.resultado_em&&occurred<=new Date(q.resultado_em)))continue;
  const until=addMinutes(occurred,cfg.human_quiet_minutes);
  if(q.status==='venda_registrada'){
   await client.query('UPDATE solicitacoes_orcamento SET ultima_humana_em=$3,silencio_ate=$4 WHERE empresa_id=$1 AND id=$2',[c.id,q.id,occurred,until]);
   continue;
  }
  await client.query("UPDATE solicitacoes_orcamento SET status='em_atendimento',atendimento_iniciado_em=coalesce(atendimento_iniciado_em,$3),ultima_humana_em=$3,silencio_ate=$4,recuperar_em=NULL,resultado_em=NULL,resultado_por=NULL,motivo_resultado=NULL,atualizado_em=$5 WHERE empresa_id=$1 AND id=$2",[c.id,q.id,occurred,until,now]);
  await cancelQueued(client,q,['QUOTE_ACK','QUOTE_STORE','QUOTE_REMINDER','QUOTE_RECOVERY'],'HUMAN_ATTENDANCE',now);
 }
 return quotes.length;
}
async function settleOrigins(client,c,aliases,now){
 const cfg=await settings(client,c.id),humans=await resolvePendingHumans(client,c.id,aliases,cfg.human_quiet_minutes,now);
 for(const h of humans)await applyHumanObservation(client,c,{customerPhone:h.destination,messageId:h.message_id},new Date(h.occurred_at),now);
 return humans.length;
}
export async function settleOutgoingOrigins(client,companyId,customerPhone,now=new Date()){
 return settleOrigins(client,await lockCompany(client,companyId),commercialPhoneAliases(customerPhone),now);
}
export async function observeCompanyMessage(client,input,now=new Date()){
 if(input.fromMe!==true||input.group!==false||input.instanceVerified!==true||!input.messageId)return {kind:'IGNORED'};
 const c=await lockCompany(client,input.companyId);
 if(input.instance!==c.n8n_instance)throw Error('commercial_instance_mismatch');
 const destination=phone(input.customerPhone),occurred=instant(input.occurredAt),cfg=await settings(client,c.id);
 if(occurred.getTime()>instant(now).getTime()+60000)throw Error('commercial_future_event');
 const origin=await recordOutgoingOrigin(client,{companyId:c.id,customerPhone:destination,aliases:commercialPhoneAliases(destination),messageId:input.messageId,occurredAt:occurred,quietMinutes:cfg.human_quiet_minutes,apiSent:input.apiSent===true},now);
 if(origin.kind!=='HUMAN_ATTENDANCE'||origin.duplicate)return {kind:origin.kind,quotes:0,duplicate:origin.duplicate};
 const quotes=await applyHumanObservation(client,c,input,occurred,now);
 return {kind:'HUMAN_ATTENDANCE',quotes};
}
export async function registerQuoteOutcome(client,input,now=new Date()){
 const c=await lockCompany(client,input.companyId),q=await lockQuote(client,c.id,input.reference),cfg=await settings(client,c.id);
 const actor=String(input.actor||'').trim(),reason=String(input.reason||'').trim();
 if(!actor||reason.length<3||!String(input.eventKey||'').trim())throw Error('commercial_outcome_evidence_required');
 if(!['sem_venda','venda_registrada','retomar'].includes(input.outcome))throw Error('commercial_invalid_outcome');
 if(input.outcome==='retomar'){
  if(!await event(client,q,'outcome:'+input.eventKey,'REOPEN',actor,now))return {duplicate:true};
  await client.query("UPDATE solicitacoes_orcamento SET status='em_atendimento',recuperar_em=NULL,resultado_em=NULL,resultado_por=NULL,motivo_resultado=NULL,receita_informada=NULL,silencio_ate=$3,atendimento_iniciado_em=coalesce(atendimento_iniciado_em,$4),atualizado_em=$4::timestamptz WHERE empresa_id=$1 AND id=$2",[c.id,q.id,addMinutes(now,cfg.human_quiet_minutes),now]);
 }else{
  if(terminal.has(q.status)){if(q.status===input.outcome)return {duplicate:true};throw Error('commercial_reopen_before_correction');}
  const amount=input.outcome==='venda_registrada'?Number(input.amount):null;
  if(input.outcome==='venda_registrada'&&(!Number.isFinite(amount)||amount<=0||amount>999999999999.99||Math.abs(amount*100-Math.round(amount*100))>0.0001))throw Error('commercial_invalid_revenue');
  if(!await event(client,q,'outcome:'+input.eventKey,input.outcome,actor,now))return {duplicate:true};
  await client.query('UPDATE solicitacoes_orcamento SET status=$3,resultado_em=$4,resultado_por=$5,motivo_resultado=$6,receita_informada=$7,recuperar_em=$8,atualizado_em=$4::timestamptz WHERE empresa_id=$1 AND id=$2',[c.id,q.id,input.outcome,now,actor,reason.slice(0,2000),amount,input.outcome==='sem_venda'?addMinutes(now,cfg.recovery_minutes):null]);
 }
 await cancelQueued(client,q,['QUOTE_ACK','QUOTE_STORE','QUOTE_REMINDER','QUOTE_RECOVERY'],'OUTCOME_CHANGED',now);
 return {duplicate:false};
}
export async function collectDueQuoteMessages(client,companyId,now=new Date()){
 const c=await lockCompany(client,companyId),cfg=await settings(client,c.id);if(!cfg.sends_enabled)return {enabled:false,queued:0};
 const quotes=(await client.query("SELECT *,criado_em AT TIME ZONE current_setting('TimeZone') AS recebido_em FROM solicitacoes_orcamento WHERE empresa_id=$1 AND referencia IS NOT NULL AND status IN('novo','sem_venda') ORDER BY id FOR UPDATE",[c.id])).rows;
 let queued=0;
 for(const q of quotes){
  if(q.silencio_ate&&new Date(q.silencio_ate)>instant(now))continue;
  if(q.status==='novo'&&!q.atendimento_iniciado_em){
   const previous=(await client.query("SELECT * FROM nexora_commercial_outbox WHERE empresa_id=$1 AND quote_id=$2 AND kind IN('QUOTE_STORE','QUOTE_REMINDER') ORDER BY id DESC LIMIT 1",[c.id,q.id])).rows[0];
   if(!previous||!['ACCEPTED','DELIVERED'].includes(previous.status)||addMinutes(previous.accepted_at,cfg.reminder_minutes)>instant(now))continue;
   if(await queue(client,q,'QUOTE_REMINDER',q.referencia+':reminder:'+previous.id,c.n8n_kitchen_whatsapp||c.whatsapp,
    `LEMBRETE DE ORÇAMENTO\n${q.referencia}\n${q.cliente} ainda aguarda o primeiro retorno.\nAtender: https://wa.me/${phone(q.telefone)}`,now))queued++;
  }else if(q.status==='sem_venda'&&q.recuperar_em&&new Date(q.recuperar_em)<=instant(now)&&!q.recuperacao_enviada_em){
   // Outro orçamento do mesmo cliente em atendimento ou com venda bloqueia recuperação.
   const active=(await client.query("SELECT id FROM solicitacoes_orcamento WHERE empresa_id=$1 AND telefone=ANY($2::text[]) AND id<>$3 AND status IN('novo','em_atendimento','venda_registrada') AND criado_em >= $4",[c.id,commercialPhoneAliases(q.telefone),q.id,q.recebido_em])).rows;
   if(active.length)continue;
   const order=(await client.query("SELECT pedido_id FROM pedidos WHERE company=$1 AND telefone=ANY($2::text[]) AND status IN('confirmado','finalizado') AND coalesce(confirmado_em,criado_em)>= $3 LIMIT 1",[c.slug,commercialPhoneAliases(q.telefone),q.recebido_em])).rows;
   if(order.length)continue;
   if(await queue(client,q,'QUOTE_RECOVERY',q.referencia+':recovery',q.telefone,
    `Olá! Podemos ajudar você a retomar o orçamento ${q.referencia}? Se ainda tiver interesse, responda por aqui e nossa equipe continuará o atendimento.`,now))queued++;
  }
 }
 return {enabled:true,queued};
}
async function commercialStateInvalid(client,companyId,m,now){
 const q=(await client.query("SELECT *,criado_em AT TIME ZONE current_setting('TimeZone') AS recebido_em FROM solicitacoes_orcamento WHERE empresa_id=$1 AND id=$2 FOR UPDATE",[companyId,m.quote_id])).rows[0];
 const customerKind=['QUOTE_ACK','QUOTE_RECOVERY'].includes(m.kind);
 const intent=(await client.query('SELECT id FROM nexora_automation_intents WHERE empresa_id=$1 AND commercial_outbox_id=$2',[companyId,m.id])).rows[0];
 const originUncertain=customerKind&&await originPending(client,companyId,commercialPhoneAliases(q.telefone),intent?.id||null,m.id);
 const observedQuiet=customerKind&&(await client.query("SELECT 1 FROM nexora_outgoing_observations WHERE empresa_id=$1 AND destination=ANY($2::text[]) AND status='HUMAN' AND quiet_until>$3 LIMIT 1",[companyId,commercialPhoneAliases(q.telefone),now])).rows.length;
 const anotherHuman=customerKind&&(await client.query("SELECT id FROM solicitacoes_orcamento WHERE empresa_id=$1 AND telefone=ANY($2::text[]) AND silencio_ate>$3 LIMIT 1",[companyId,commercialPhoneAliases(q.telefone),now])).rows.length;
 let recoveryBlocked=false;
 if(m.kind==='QUOTE_RECOVERY'){
  const c=(await client.query('SELECT slug FROM catalogo_empresas WHERE id=$1',[companyId])).rows[0];
  recoveryBlocked=(await client.query("SELECT id FROM solicitacoes_orcamento WHERE empresa_id=$1 AND telefone=ANY($2::text[]) AND id<>$3 AND status IN('novo','em_atendimento','venda_registrada') AND criado_em >= $4 LIMIT 1",[companyId,commercialPhoneAliases(q.telefone),q.id,q.recebido_em])).rows.length>0
   ||(await client.query("SELECT pedido_id FROM pedidos WHERE company=$1 AND telefone=ANY($2::text[]) AND status IN('confirmado','finalizado') AND coalesce(confirmado_em,criado_em)>=$3 LIMIT 1",[c.slug,commercialPhoneAliases(q.telefone),q.recebido_em])).rows.length>0;
 }
 return Boolean(originUncertain||observedQuiet||anotherHuman||recoveryBlocked||(m.kind==='QUOTE_RECOVERY'?(q.status!=='sem_venda'||!q.recuperar_em||new Date(q.recuperar_em)>instant(now)||q.recuperacao_enviada_em):(q.status!=='novo'||q.atendimento_iniciado_em)));
}
export async function claimCommercialMessage(client,companyId,messageId,now=new Date()){
 await lockCompany(client,companyId);const cfg=await settings(client,companyId);if(!cfg.sends_enabled)return null;
 const m=(await client.query("SELECT * FROM nexora_commercial_outbox WHERE empresa_id=$1 AND id=$2 AND status='QUEUED' FOR UPDATE",[companyId,messageId])).rows[0];if(!m)return null;
 if(await originPending(client,companyId,commercialPhoneAliases(m.destination)))return null;
 if(await commercialStateInvalid(client,companyId,m,now)){await client.query("UPDATE nexora_commercial_outbox SET status='CANCELLED',reason='STATE_CHANGED_BEFORE_SEND',updated_at=$3 WHERE empresa_id=$1 AND id=$2",[companyId,m.id,now]);return null;}
 if(await originPending(client,companyId,commercialPhoneAliases(m.destination)))return null;
 const claimed=(await client.query("UPDATE nexora_commercial_outbox SET status='SENDING',claimed_at=$3,updated_at=$3 WHERE empresa_id=$1 AND id=$2 RETURNING *",[companyId,m.id,now])).rows[0];
 const origin=await reserveAutomationOrigin(client,{companyId,destination:m.destination,aliases:commercialPhoneAliases(m.destination),purpose:m.kind,sourceKey:'commercial:'+m.id,commercialOutboxId:m.id},now);
 if(!origin.created)throw Error('commercial_origin_reservation_required');
 return claimed;
}
export async function revalidateCommercialClaim(client,companyId,messageId,expectedInstance,now=new Date()){
 const c=await lockCompany(client,companyId),cfg=await settings(client,companyId);
 const m=(await client.query("SELECT * FROM nexora_commercial_outbox WHERE empresa_id=$1 AND id=$2 AND status='SENDING' FOR UPDATE",[companyId,messageId])).rows[0];
 if(!m)return false;
 if(addMinutes(m.claimed_at,2)<=instant(now)){
  await client.query("UPDATE nexora_commercial_outbox SET status='REVIEW',reason='CLAIM_EXPIRED_BEFORE_HTTP',updated_at=$3 WHERE empresa_id=$1 AND id=$2",[companyId,m.id,now]);
  await client.query("UPDATE nexora_automation_intents SET status='REVIEW',reason='CLAIM_EXPIRED_BEFORE_HTTP',updated_at=$3 WHERE empresa_id=$1 AND commercial_outbox_id=$2 AND status='SENDING'",[companyId,m.id,now]);return false;
 }
 if(!cfg.sends_enabled||c.n8n_instance!==expectedInstance||await commercialStateInvalid(client,companyId,m,now)){
  await client.query("UPDATE nexora_commercial_outbox SET status='CANCELLED',reason='STATE_CHANGED_BEFORE_HTTP',updated_at=$3 WHERE empresa_id=$1 AND id=$2",[companyId,m.id,now]);
  const intent=(await client.query('SELECT id FROM nexora_automation_intents WHERE empresa_id=$1 AND commercial_outbox_id=$2',[companyId,m.id])).rows[0];
  if(intent)await cancelAutomationOrigin(client,companyId,intent.id,'STATE_CHANGED_BEFORE_HTTP',now);
  await settleOrigins(client,c,commercialPhoneAliases(m.destination),now);return false;
 }
 return true;
}
export async function finishCommercialMessage(client,companyId,messageId,result,now=new Date()){
 const c=await lockCompany(client,companyId);
 const m=(await client.query("SELECT * FROM nexora_commercial_outbox WHERE empresa_id=$1 AND id=$2 AND status='SENDING' FOR UPDATE",[companyId,messageId])).rows[0];if(!m)return false;
 const aliases=commercialPhoneAliases(m.destination),intent=(await client.query('SELECT id FROM nexora_automation_intents WHERE empresa_id=$1 AND commercial_outbox_id=$2',[companyId,m.id])).rows[0];
 let accepted=result.accepted===true&&typeof result.providerMessageId==='string'&&result.providerMessageId.trim().length>0&&result.providerMessageId.length<=256&&!/[\x00-\x1f]/.test(result.providerMessageId);
 if(intent)accepted=await finishAutomationOrigin(client,companyId,intent.id,{...result,accepted,aliases},now);
 await client.query('UPDATE nexora_commercial_outbox SET status=$3,provider_message_id=$4,accepted_at=$5,reason=$6,updated_at=$7 WHERE empresa_id=$1 AND id=$2',[companyId,m.id,accepted?'ACCEPTED':'REVIEW',accepted?result.providerMessageId:null,accepted?now:null,accepted?null:'SEND_RESULT_UNCERTAIN',now]);
 if(accepted&&m.kind==='QUOTE_RECOVERY')await client.query('UPDATE solicitacoes_orcamento SET recuperacao_enviada_em=$3 WHERE empresa_id=$1 AND id=$2',[companyId,m.quote_id,now]);
 await settleOrigins(client,c,aliases,now);
 return accepted;
}
export async function reviewStaleCommercialClaims(client,companyId,now=new Date()){
 await lockCompany(client,companyId);
 const rows=(await client.query("UPDATE nexora_commercial_outbox SET status='REVIEW',reason='WORKER_INTERRUPTED_NO_AUTOMATIC_RETRY',updated_at=$2 WHERE empresa_id=$1 AND status='SENDING' AND claimed_at< $2::timestamptz-interval '2 minutes' RETURNING id",[companyId,now])).rows;
 if(rows.length)await client.query("UPDATE nexora_automation_intents SET status='REVIEW',reason='WORKER_INTERRUPTED_NO_AUTOMATIC_RETRY',updated_at=$3 WHERE empresa_id=$1 AND commercial_outbox_id=ANY($2::bigint[]) AND status='SENDING'",[companyId,rows.map(r=>r.id),now]);
 await reviewStaleAutomationOrigins(client,companyId,now);
 return rows.length;
}
export async function commercialBotPolicy(client,companyId,customerPhone,now=new Date(),{ignoreIntent=null}={}){
 const aliases=commercialPhoneAliases(customerPhone);
 if(await originPending(client,companyId,aliases,ignoreIntent))return {mode:'HUMAN',bot_enabled:false,quiet_until:null,review_required:true,reason:'OUTGOING_ORIGIN_UNCERTAIN'};
 const result=await client.query("SELECT max(until_at) quiet_until FROM (SELECT silencio_ate until_at FROM solicitacoes_orcamento WHERE empresa_id=$1 AND telefone=ANY($2::text[]) AND silencio_ate>$3 UNION ALL SELECT quiet_until FROM nexora_outgoing_observations WHERE empresa_id=$1 AND destination=ANY($2::text[]) AND status='HUMAN' AND quiet_until>$3) q",[companyId,aliases,now]);
 const until=result.rows[0]?.quiet_until;
 return until?{mode:'HUMAN',bot_enabled:false,quiet_until:until}:{mode:'BOT',bot_enabled:true,quiet_until:null};
}
