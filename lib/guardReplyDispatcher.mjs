import {createHash} from 'node:crypto';
import {empresaHomologacao} from './homologacaoRuntime.mjs';
import {commercialPhoneAliases,commercialBotPolicy,settleOutgoingOrigins} from './quoteAttendance.mjs';
import {reserveAutomationOrigin,finishAutomationOrigin,cancelAutomationOrigin} from './automatedMessageOrigin.mjs';
const kinds=new Set(['BOT_MENU','BOT_REPLY','BOT_HANDOFF_ACK','STORE_NOTICE','ORDER_STATUS']);
const identifier=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x1f]/.test(v);
async function transaction(pool,fn){const client=await pool.connect();try{await client.query('BEGIN');const r=await fn(client);await client.query('COMMIT');return r;}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
async function context(client,input,env,now,ignoreIntent=null,receiptOrderId=null){
 if(!identifier(input.instance)||!identifier(input.company)||!identifier(input.owner)||!identifier(input.source_message_id)||!kinds.has(input.reply_kind)||typeof input.text!=='string'||!input.text.trim()||input.text.length>4000||input.text.includes('\0')||!Number.isInteger(input.part??0)||(input.part??0)<0||(input.part??0)>20)throw Error('reply_invalid_request');
 const companies=(await client.query('SELECT * FROM catalogo_empresas WHERE n8n_instance=$1 AND slug=$2 AND ativo AND NOT coalesce(bloqueado,false) FOR UPDATE',[input.instance,input.company])).rows;
 if(companies.length!==1)throw Error('reply_company_identity');
 const company=empresaHomologacao(companies[0],env);
 const inbox=(await client.query("SELECT customer_phone,session_id,payload FROM n8n_guard_inbox WHERE business_id=$1 AND message_id=$2 AND owner=$3 AND status='PROCESSING' FOR UPDATE",[String(company.id),input.source_message_id,input.owner])).rows[0];
 if(!inbox)throw Error('reply_processing_owner_required');
 const conversation=(await client.query('SELECT mode,bot_enabled,processing_owner,processing_message_id,processing_until FROM n8n_conversations WHERE business_id=$1 AND customer_phone=$2 AND session_id=$3 FOR UPDATE',[String(company.id),inbox.customer_phone,inbox.session_id])).rows[0];
 if(!conversation||conversation.processing_owner!==input.owner||conversation.processing_message_id!==input.source_message_id||new Date(conversation.processing_until)<=new Date(now))throw Error('reply_processing_lease_required');
 let receiptOrder=null;
 if(receiptOrderId!==null){
  if(!identifier(receiptOrderId)||!['STORE_NOTICE','BOT_REPLY'].includes(input.reply_kind))throw Error('reply_receipt_kind');
  receiptOrder=(await client.query("SELECT pedido_id,telefone FROM pedidos WHERE company=$1 AND pedido_id=$2 AND status IN ('confirmado','finalizado') AND nullif(btrim(client_order_key),'') IS NOT NULL",[company.slug,receiptOrderId])).rows[0];
  if(!receiptOrder||!commercialPhoneAliases(inbox.customer_phone).includes(String(receiptOrder.telefone||'').replace(/\D/g,'')))throw Error('reply_receipt_order_identity');
 }
 let target=inbox.customer_phone;
 if(input.reply_kind==='STORE_NOTICE')target=company.n8n_kitchen_whatsapp||company.whatsapp;
 if(input.reply_kind==='ORDER_STATUS'){
  if(inbox.payload?.store_authorized!==true||!identifier(input.order_id))throw Error('reply_store_authorization_required');
  const order=(await client.query('SELECT telefone FROM pedidos WHERE company=$1 AND pedido_id=$2',[company.slug,input.order_id])).rows[0];
  if(!order)throw Error('reply_order_identity');target=order.telefone;
 }
 if(!/^55\d{10,11}$/.test(target||''))throw Error('reply_destination_invalid');
 if(['BOT_MENU','BOT_REPLY'].includes(input.reply_kind)&&(conversation.mode!=='BOT'||conversation.bot_enabled!==true))return {company,target,blocked:'CONVERSATION_HUMAN'};
 if(input.reply_kind==='BOT_HANDOFF_ACK'&&conversation.mode!=='HUMAN')throw Error('reply_handoff_required');
 const customer=input.reply_kind==='ORDER_STATUS'?target:inbox.customer_phone;
 if(!(await commercialBotPolicy(client,company.id,customer,now,{ignoreIntent})).bot_enabled)return {company,target,blocked:'CUSTOMER_HUMAN_OR_REVIEW'};
 const cfg=(await client.query('SELECT sends_enabled FROM nexora_commercial_settings WHERE empresa_id=$1',[company.id])).rows[0];
 return {company,target,enabled:cfg?.sends_enabled===true,receiptOrder};
}
// Unico transporte para respostas do Guard: instancia/destinatario sempre resolvidos no banco.
// A origem e persistida antes do HTTP. Nao faz retry, mesmo em timeout ou perda de persistencia.
export async function dispatchGuardReply(pool,input,{fetchImpl=fetch,env=process.env,now=()=>new Date(),receiptOrderId=null}={}){
 const plan=await transaction(pool,async client=>{
  const c=await context(client,input,env,now(),null,receiptOrderId);
  if(c.blocked)return {result:{kind:'IGNORED_HUMAN_MODE',destination:c.target,accepted:false,real_sends:0,simulated_sends:0}};
  if(!c.enabled){
   if(input.dry_run===true&&env.NEXORA_HOMOLOGACAO==='true')return {result:{kind:'SIMULATED',destination:c.target,accepted:false,real_sends:0,simulated_sends:1}};
   return {result:{kind:'SENDS_DISABLED',destination:c.target,accepted:false,real_sends:0,simulated_sends:0}};
  }
  if(input.dry_run===true)throw Error('reply_dry_run_requires_disabled_homologation');
  if(env.NEXORA_HOMOLOGACAO==='true')throw Error('reply_real_homologation_refused');
  const sourceKey=(receiptOrderId?'order-receipt:':'guard:')+input.reply_kind+':'+createHash('sha256').update(JSON.stringify(receiptOrderId?[receiptOrderId]:[input.source_message_id,input.part??0])).digest('hex');
  const reserved=await reserveAutomationOrigin(client,{companyId:c.company.id,destination:c.target,aliases:commercialPhoneAliases(c.target),purpose:input.reply_kind,sourceKey},now());
  if(!reserved.created)return {result:{kind:reserved.intent?'DUPLICATE':'ORIGIN_UNCERTAIN',destination:c.target,accepted:receiptOrderId!==null&&reserved.intent?.status==='ACCEPTED',real_sends:0,simulated_sends:0}};
  return {...c,intent:reserved.intent};
 });
 if(plan.result)return plan.result;
 let accepted=false,providerMessageId=null,httpStarted=false;
 try{
  const base=new URL(env.EVOLUTION_API_URL);
  if(!['http:','https:'].includes(base.protocol)||base.username||base.password||base.search||base.hash||!env.EVOLUTION_API_KEY)throw Error('reply_transport_configuration');
  const root=base.href.replace(/\/$/,''),instance=encodeURIComponent(plan.company.n8n_instance),headers={apikey:env.EVOLUTION_API_KEY,'Content-Type':'application/json'};
  const connection=await fetchImpl(root+'/instance/connectionState/'+instance,{headers,signal:AbortSignal.timeout(10000)}),state=await connection.json();
  if(!connection.ok||state?.instance?.state!=='open'||state.instance.instanceName&&state.instance.instanceName!==plan.company.n8n_instance)throw Error('reply_instance_not_open');
  const allowed=await transaction(pool,async client=>{
   const fresh=await context(client,input,env,now(),plan.intent.id,receiptOrderId);
   const valid=fresh.enabled&&!fresh.blocked&&fresh.company.id===plan.company.id&&fresh.company.n8n_instance===plan.company.n8n_instance&&fresh.target===plan.target&&new Date(now()).getTime()-new Date(plan.intent.created_at).getTime()<120000;
   if(!valid){await cancelAutomationOrigin(client,plan.company.id,plan.intent.id,'STATE_CHANGED_BEFORE_HTTP',now());await settleOutgoingOrigins(client,plan.company.id,plan.target,now());}
   return valid;
  });
  if(!allowed)return {kind:'CANCELLED_BEFORE_HTTP',destination:plan.target,accepted:false,real_sends:0,simulated_sends:0};
  httpStarted=true;
  const response=await fetchImpl(root+'/message/sendText/'+instance,{method:'POST',headers,signal:AbortSignal.timeout(10000),body:JSON.stringify({number:plan.target,text:input.text})}),receipt=await response.json();
  const jid=String(receipt?.key?.remoteJid||'');
  accepted=response.ok&&receipt?.key?.fromMe===true&&identifier(receipt?.key?.id)&&/^55\d{10,11}@s\.whatsapp\.net$/.test(jid)&&commercialPhoneAliases(plan.target).includes(jid.split('@')[0]);
  providerMessageId=accepted?receipt.key.id:null;
 }catch{accepted=false;}
 const persisted=await transaction(pool,async client=>{
  const confirmed=await finishAutomationOrigin(client,plan.company.id,plan.intent.id,{accepted,providerMessageId,aliases:commercialPhoneAliases(plan.target)},now());
  await settleOutgoingOrigins(client,plan.company.id,plan.target,now());return confirmed;
 });
 return {kind:persisted?'ACCEPTED':'REVIEW',destination:plan.target,accepted:persisted,provider_message_id:persisted?providerMessageId:null,real_sends:httpStarted?1:0,simulated_sends:0,delivery_confirmed:false};
}
export async function dispatchGuardReplies(pool,input,options={}){
 if(!Array.isArray(input.replies)||input.replies.length<1||input.replies.length>5||!['pedido_loja','confirmacao_cliente','status_pedido','atendimento_humano','menu'].includes(input.reply_type))throw Error('reply_batch_invalid');
 const results=[];
 for(const r of input.replies){
  const result=await dispatchGuardReply(pool,{instance:input.instance,company:input.company,owner:input.owner,source_message_id:input.source_message_id,dry_run:input.dry_run,reply_kind:r.reply_kind,text:r.text,part:r.part,order_id:r.order_id},options);
  results.push(result);if(['REVIEW','SENDS_DISABLED','ORIGIN_UNCERTAIN'].includes(result.kind))break;
 }
 return {kind:'REPLIES_RESULT',reply_type:input.reply_type,results};
}
