// Todas as funcoes exigem uma transacao do chamador. Sem HTTP, texto de mensagem ou chaves.
import {createHash} from 'node:crypto';
const apiSource=mid=>'observed-api:'+createHash('sha256').update(mid).digest('hex');
async function clearKnownApiReview(client,companyId,aliases,mid,now){
 await client.query("UPDATE nexora_automation_intents SET status='CANCELLED',reason='API_ORIGIN_MATCHED',updated_at=$4 WHERE empresa_id=$1 AND source_key=$2 AND destination=ANY($3::text[]) AND status='REVIEW' AND reason='API_ORIGIN_UNCONFIRMED'",[companyId,apiSource(mid),aliases,now]);
}
const purposes=new Set(['QUOTE_ACK','QUOTE_STORE','QUOTE_REMINDER','QUOTE_RECOVERY','BOT_MENU','BOT_REPLY','BOT_HANDOFF_ACK','STORE_NOTICE','ORDER_STATUS']);
const identifier=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x1f]/.test(v);
const destination=v=>typeof v==='string'&&/^55\d{10,11}$/.test(v);
const canonical=v=>/^55\d{2}9[6-9]\d{7}$/.test(v)?v.slice(0,4)+v.slice(5):v;
const validAliases=(to,aliases)=>Array.isArray(aliases)&&aliases.length>0&&aliases.length<=2&&aliases.includes(to)&&aliases.every(p=>destination(p)&&canonical(p)===canonical(to));
async function lock(client,companyId){
 const c=(await client.query('SELECT id FROM catalogo_empresas WHERE id=$1 AND ativo AND NOT coalesce(bloqueado,false) FOR UPDATE',[companyId])).rows[0];
 if(!c)throw Error('origin_company_unavailable');
}
export async function originPending(client,companyId,aliases,ignoreIntent=null,ignoreOutbox=null){
 return (await client.query('SELECT nexora_outgoing_origin_pending($1,$2::text[],$3,$4) blocked',[companyId,aliases,ignoreIntent,ignoreOutbox])).rows[0].blocked;
}
async function transportPending(client,companyId,aliases){
 return (await client.query("SELECT EXISTS(SELECT 1 FROM nexora_automation_intents WHERE empresa_id=$1 AND destination=ANY($2::text[]) AND status IN ('SENDING','REVIEW')) OR EXISTS(SELECT 1 FROM nexora_commercial_outbox WHERE empresa_id=$1 AND destination=ANY($2::text[]) AND status IN ('SENDING','REVIEW')) blocked",[companyId,aliases])).rows[0].blocked;
}
export async function reserveAutomationOrigin(client,input,now=new Date()){
 const {companyId,destination:to,aliases,purpose,sourceKey,commercialOutboxId=null}=input;
 if(!destination(to)||!purposes.has(purpose)||!identifier(sourceKey)||!validAliases(to,aliases))throw Error('origin_invalid_reservation');
 await lock(client,companyId);
 const previous=(await client.query('SELECT * FROM nexora_automation_intents WHERE empresa_id=$1 AND source_key=$2 FOR UPDATE',[companyId,sourceKey])).rows[0];
 if(previous){
  if(previous.destination!==to||previous.purpose!==purpose||String(previous.commercial_outbox_id||'')!==String(commercialOutboxId||''))throw Error('origin_source_reused');
  return {created:false,intent:previous};
 }
 const enabled=(await client.query('SELECT sends_enabled FROM nexora_commercial_settings WHERE empresa_id=$1',[companyId])).rows[0]?.sends_enabled===true;
 if(!enabled)return {created:false,intent:null,reason:'SENDS_DISABLED'};
 if(await originPending(client,companyId,aliases,null,commercialOutboxId))return {created:false,intent:null,reason:'ORIGIN_UNCERTAIN'};
 if(commercialOutboxId!==null){
  const source=(await client.query("SELECT id FROM nexora_commercial_outbox WHERE empresa_id=$1 AND id=$2 AND destination=$3 AND kind=$4 AND status='SENDING' FOR UPDATE",[companyId,commercialOutboxId,to,purpose])).rows[0];
  if(!source)throw Error('origin_outbox_identity');
 }
 const intent=(await client.query("INSERT INTO nexora_automation_intents(empresa_id,destination,purpose,source_key,commercial_outbox_id,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$6) RETURNING *",[companyId,to,purpose,sourceKey,commercialOutboxId,now])).rows[0];
 return {created:true,intent};
}
export async function knownAutomatedOrigin(client,companyId,aliases,messageId){
 if(!identifier(messageId))throw Error('origin_invalid_mid');
 return (await client.query("SELECT EXISTS(SELECT 1 FROM nexora_automation_intents WHERE empresa_id=$1 AND destination=ANY($2::text[]) AND provider_message_id=$3 AND status='ACCEPTED') OR EXISTS(SELECT 1 FROM nexora_commercial_outbox WHERE empresa_id=$1 AND destination=ANY($2::text[]) AND provider_message_id=$3 AND status IN ('ACCEPTED','DELIVERED')) known",[companyId,aliases,messageId])).rows[0].known;
}
export async function recordOutgoingOrigin(client,input,now=new Date()){
 const {companyId,customerPhone,aliases,messageId,occurredAt,quietMinutes}=input;
 if(!destination(customerPhone)||!identifier(messageId)||!validAliases(customerPhone,aliases)||!Number.isInteger(quietMinutes)||quietMinutes<1||quietMinutes>10080)throw Error('origin_invalid_observation');
 const occurred=new Date(occurredAt),seen=new Date(now);
 if(!Number.isFinite(occurred.getTime())||occurred.getTime()>seen.getTime()+60000)throw Error('origin_invalid_event_time');
 await lock(client,companyId);
 const previous=(await client.query('SELECT * FROM nexora_outgoing_observations WHERE empresa_id=$1 AND message_id=$2 FOR UPDATE',[companyId,messageId])).rows[0];
 if(previous&&!aliases.includes(previous.destination))throw Error('origin_mid_recipient_conflict');
 if(await knownAutomatedOrigin(client,companyId,aliases,messageId)){
  if(previous?.status==='HUMAN')throw Error('origin_mid_already_human');
  await clearKnownApiReview(client,companyId,aliases,messageId,now);
  if(previous?.status==='PENDING')await client.query("UPDATE nexora_outgoing_observations SET status='AUTOMATED',resolved_at=$3 WHERE empresa_id=$1 AND message_id=$2",[companyId,messageId,now]);
  return {kind:'AUTOMATED_MESSAGE',duplicate:!!previous};
 }
 if(previous)return {kind:previous.status==='PENDING'?'REVIEW_OUTGOING_ORIGIN':previous.status==='AUTOMATED'?'AUTOMATED_MESSAGE':'HUMAN_ATTENDANCE',duplicate:true,observation:previous};
 // SEND_MESSAGE e emitido pela API, nao pelo operador no celular. Sem MID conhecido,
 // manter revisao persistente; nunca iniciar atendimento humano nem retry por esse evento.
 if(input.apiSent===true)await client.query("INSERT INTO nexora_automation_intents(empresa_id,destination,purpose,source_key,status,reason,created_at,updated_at) VALUES($1,$2,'BOT_REPLY',$3,'REVIEW','API_ORIGIN_UNCONFIRMED',$4,$4) ON CONFLICT(empresa_id,source_key) DO NOTHING",[companyId,customerPhone,apiSource(messageId),now]);
 const pending=await transportPending(client,companyId,aliases),until=pending?null:new Date(occurred.getTime()+quietMinutes*60000);
 const observation=(await client.query('INSERT INTO nexora_outgoing_observations(empresa_id,message_id,destination,occurred_at,status,quiet_until,created_at,resolved_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',[companyId,messageId,customerPhone,occurred,pending?'PENDING':'HUMAN',until,seen,pending?null:seen])).rows[0];
 return {kind:pending?'REVIEW_OUTGOING_ORIGIN':'HUMAN_ATTENDANCE',duplicate:false,observation};
}
export async function finishAutomationOrigin(client,companyId,intentId,result,now=new Date()){
 await lock(client,companyId);
 const intent=(await client.query('SELECT * FROM nexora_automation_intents WHERE empresa_id=$1 AND id=$2 FOR UPDATE',[companyId,intentId])).rows[0];
 if(!intent)return false;
 if(intent.status!=='SENDING')return intent.status==='ACCEPTED'&&result.accepted===true&&result.providerMessageId===intent.provider_message_id;
 let accepted=result.accepted===true&&identifier(result.providerMessageId)&&validAliases(intent.destination,result.aliases),reason=accepted?null:'SEND_RESULT_UNCERTAIN';
 if(accepted){
  const collision=(await client.query("SELECT destination,status FROM nexora_outgoing_observations WHERE empresa_id=$1 AND message_id=$2",[companyId,result.providerMessageId])).rows[0];
  if(collision&&(collision.status==='HUMAN'||!result.aliases?.includes(collision.destination))){accepted=false;reason='MID_ORIGIN_CONFLICT';}
 }
 await client.query('UPDATE nexora_automation_intents SET status=$3,provider_message_id=$4,reason=$5,updated_at=$6 WHERE empresa_id=$1 AND id=$2',[companyId,intent.id,accepted?'ACCEPTED':'REVIEW',accepted?result.providerMessageId:null,reason,now]);
 if(accepted){
  await clearKnownApiReview(client,companyId,result.aliases,result.providerMessageId,now);
  await client.query("UPDATE nexora_outgoing_observations SET status='AUTOMATED',resolved_at=$4 WHERE empresa_id=$1 AND message_id=$2 AND destination=ANY($3::text[]) AND status='PENDING'",[companyId,result.providerMessageId,result.aliases,now]);
 }
 return accepted;
}
export async function cancelAutomationOrigin(client,companyId,intentId,reason,now=new Date()){
 await lock(client,companyId);
 return (await client.query("UPDATE nexora_automation_intents SET status='CANCELLED',reason=$3,updated_at=$4 WHERE empresa_id=$1 AND id=$2 AND status='SENDING' RETURNING id",[companyId,intentId,reason,now])).rows.length>0;
}
export async function resolvePendingHumans(client,companyId,aliases,quietMinutes,now=new Date()){
 if(!Number.isInteger(quietMinutes)||quietMinutes<1||quietMinutes>10080)throw Error('origin_invalid_quiet_period');
 await lock(client,companyId);
 // Um MID legado aceito pode resolver a observacao API mesmo antes de liberar
 // outras origens incertas desse destinatario. A revisao de MID desconhecido permanece.
 const apiPending=(await client.query("SELECT message_id FROM nexora_outgoing_observations WHERE empresa_id=$1 AND destination=ANY($2::text[]) AND status='PENDING'",[companyId,aliases])).rows;
 for(const row of apiPending)if(await knownAutomatedOrigin(client,companyId,aliases,row.message_id)){
  await clearKnownApiReview(client,companyId,aliases,row.message_id,now);
  await client.query("UPDATE nexora_outgoing_observations SET status='AUTOMATED',resolved_at=$3 WHERE empresa_id=$1 AND message_id=$2 AND status='PENDING'",[companyId,row.message_id,now]);
 }
 if(await transportPending(client,companyId,aliases))return [];
 const rows=(await client.query("SELECT * FROM nexora_outgoing_observations WHERE empresa_id=$1 AND destination=ANY($2::text[]) AND status='PENDING' ORDER BY occurred_at,message_id FOR UPDATE",[companyId,aliases])).rows;
 const humans=[];
 for(const row of rows){
  const known=await knownAutomatedOrigin(client,companyId,aliases,row.message_id),until=known?null:new Date(new Date(row.occurred_at).getTime()+quietMinutes*60000);
  await client.query('UPDATE nexora_outgoing_observations SET status=$3,quiet_until=$4,resolved_at=$5 WHERE empresa_id=$1 AND message_id=$2',[companyId,row.message_id,known?'AUTOMATED':'HUMAN',until,now]);
  if(!known)humans.push({...row,status:'HUMAN',quiet_until:until});
 }
 return humans;
}
export async function reviewStaleAutomationOrigins(client,companyId,now=new Date()){
 await lock(client,companyId);
 return (await client.query("UPDATE nexora_automation_intents SET status='REVIEW',reason='WORKER_INTERRUPTED_NO_AUTOMATIC_RETRY',updated_at=$2 WHERE empresa_id=$1 AND status='SENDING' AND created_at<$2::timestamptz-interval '2 minutes' RETURNING id",[companyId,now])).rows.length;
}
