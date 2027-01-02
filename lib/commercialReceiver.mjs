import {randomUUID} from 'node:crypto';
import {companyOutgoingEvent} from './commercialWebhook.mjs';
import {commercialPhoneAliases,commercialBotPolicy,observeCompanyMessage,prepareQuoteMessages} from './quoteAttendance.mjs';
import {clienteHomologacaoPermitido,configuracaoHomologacao} from './homologacaoRuntime.mjs';
import {dispatchGuardReply} from './guardReplyDispatcher.mjs';
import {deliveryTypeLabel,paymentMethodLabel} from './orderValues.mjs';
import {quoteIntakeRequested,quoteIntakeQuestion,readQuoteIntake,startQuoteIntake,completeQuoteIntake} from './quoteIntake.mjs';

const identifier=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x1f]/.test(v);
const normalized=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
async function transaction(pool,fn){
 const client=await pool.connect();
 try{await client.query('BEGIN');const result=await fn(client);await client.query('COMMIT');return result;}
 catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}

// Only the authenticated service endpoint calls this parser. No client company,
// destination, role, raw API key or test-instance mapping is accepted as authority.
export function parseCommercialEvent(payload,now=new Date()){
 if(!payload||!['messages.upsert','MESSAGES_UPSERT','send.message','SEND_MESSAGE'].includes(payload.event))return null;
 const d=payload.data,k=d?.key;
 if(!identifier(payload.instance)||!k||typeof k.fromMe!=='boolean'||!identifier(k.id))return null;
 const primary=String(k.remoteJid||''),jid=/^\d+@lid$/.test(primary)?String(k.remoteJidAlt||''):primary;
 if(!/^55\d{10,11}@s\.whatsapp\.net$/.test(jid))return null;
 const timestamp=Number(d.messageTimestamp),epoch=new Date(now).getTime();
 if(!Number.isSafeInteger(timestamp)||timestamp<=0||timestamp*1000>epoch+60000)return null;
 const api=['send.message','SEND_MESSAGE'].includes(payload.event);
 if(api&&!k.fromMe)return null;
 const m=d.message||{},text=m.conversation??m.extendedTextMessage?.text??m.buttonsResponseMessage?.selectedButtonId??m.listResponseMessage?.singleSelectReply?.selectedRowId;
 if(!k.fromMe&&(typeof text!=='string'||!text.trim()||text.length>4000||text.includes('\0')))return null;
 return {instance:payload.instance,phone:jid.split('@')[0],messageId:k.id,fromMe:k.fromMe,
  text:k.fromMe?'':text.trim(),timestamp,stale:epoch-timestamp*1000>300000,
  outgoing:k.fromMe?companyOutgoingEvent(payload):null};
}

export function catalogReference(text){
 const lines=String(text||'').split(/\r?\n/),refs=[];
 for(const line of lines){
  const m=line.match(/^\s*(Pedido|Or[cç]amento)\s+NEXORA\s*:\s*(.*?)\s*$/i);
  if(!m)continue;
  const ref=m[2].replace(/\s*-\s*/g,'-');
  if(!/^(CAT|ORC)-[A-Za-z0-9-]{8,100}$/.test(ref)||(/^(pedido)$/i.test(m[1])!==ref.startsWith('CAT-')))return {invalid:true};
  refs.push({type:ref.startsWith('CAT-')?'ORDER':'QUOTE',id:ref});
 }
 return refs.length===1?refs[0]:refs.length?{invalid:true}:null;
}
function menu(company){
 const config=company.n8n_menu,items=Array.isArray(config?.items)?config.items:[];
 return items.filter(i=>i.enabled!==false&&Number.isSafeInteger(Number(i.number))&&Number(i.number)>0&&Number(i.number)<100&&typeof i.label==='string').slice(0,12);
}
function catalogUrl(company,env){
 const u=new URL(env.NEXT_PUBLIC_BASE_URL||env.APP_URL||'');
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw Error('inbound_catalog_url_configuration');
 return u.origin+'/'+encodeURIComponent(company.slug);
}
function menuMessage(company,env){
 const title=String(company.titulo_publico||company.nome||company.slug);
 return [String(company.n8n_greeting||`Olá! Bem-vindo à ${title}.`),...menu(company).map(i=>`${i.number} - ${i.label}`),`Catálogo: ${catalogUrl(company,env)}`].join('\n').slice(0,4000);
}
function receiptMessages(company,order,items){
 const number=order.numero_sequencial??order.numero_dia,lines=items.map(i=>`${i.quantidade}x ${i.nome_produto||i.produto}${i.variant_title?' ('+i.variant_title+')':''}`).join('\n');
 const total=Number(order.total);if(!items.length||!Number.isFinite(total)||total<=0)throw Error('inbound_order_incomplete');
 const customer=typeof order.cliente==='string'?order.cliente.replace(/[\r\n]/g,' ').trim().slice(0,200):'';
 const label=number?' #'+number:'',summary=`Pedido${label}${customer?'\nCliente: '+customer:''}\n${lines.length>2800?lines.slice(0,2800)+'\nConsulte os demais itens no painel.':lines}\nTotal: R$ ${total.toFixed(2).replace('.',',')}\n${deliveryTypeLabel(order.entrega_retirada)}\nPagamento: ${paymentMethodLabel(order.pagamento)}`;
 return [{reply_kind:'STORE_NOTICE',text:`NOVO PEDIDO — ${company.nome}\n${summary}\nAtender: https://wa.me/${String(order.telefone).replace(/\D/g,'')}\nAbra o painel para aceitar e acompanhar.`},
  {reply_kind:'BOT_REPLY',text:`Seu pedido${label} foi registrado na ${company.nome}. Aguarde a confirmação de aceite da equipe.\n${summary}`}];
}
async function saveMemory(client,company,p,{order=null,human=false}={}){
 const row=(await client.query('SELECT * FROM memoria_comercial WHERE session_id=$1 FOR UPDATE',[p.session_id])).rows[0];
 if(row&&(![company.slug,company.n8n_instance].includes(row.company)||!commercialPhoneAliases(p.numero).includes(row.user_id)))throw Error('inbound_memory_identity_conflict');
 if(row&&(row.precisa_humano||row.lead_stage==='aguardando_atendimento_humano')&&!human)throw Error('inbound_memory_human');
 const stage=human?'aguardando_atendimento_humano':order?'aguardando_aceite_loja':'menu_principal';
 const values=[p.session_id,row?.user_id||p.numero,company.slug,human,stage,order?.pedido_id||null,
  JSON.stringify(order?{itens:order.itens,total:Number(order.total)}:{itens:[],total:0})];
 if(row)await client.query(`UPDATE memoria_comercial SET company=$3,precisa_humano=$4,lead_stage=$5,intent=CASE WHEN $4 THEN 'humano' ELSE 'pedido' END,
  pedido_id=coalesce($6,pedido_id),pedido_atual=CASE WHEN $6::text IS NULL THEN pedido_atual ELSE $7::jsonb END,updated_at=now() WHERE session_id=$1 AND user_id=$2`,values);
 else await client.query(`INSERT INTO memoria_comercial(session_id,user_id,company,precisa_humano,lead_stage,intent,pedido_id,pedido_atual)
  VALUES($1,$2,$3,$4,$5,CASE WHEN $4 THEN 'humano' ELSE 'pedido' END,$6,$7::jsonb)`,values);
}
async function companyFor(client,instance,claimedCompany){
 const rows=(await client.query('SELECT * FROM catalogo_empresas WHERE n8n_instance=$1 AND ativo AND NOT coalesce(bloqueado,false) ORDER BY id FOR UPDATE',[instance])).rows;
 if(rows.length!==1||claimedCompany&&claimedCompany!==rows[0].slug)throw Error('inbound_company_identity');
 return rows[0];
}

export async function receiveCommercialMessage(pool,input,{env=process.env,fetchImpl=fetch,now=()=>new Date()}={}){
 const event=parseCommercialEvent(input?.payload,now());
 if(!event)return {kind:'IGNORED',real_sends:0};
 if(env.NEXORA_HOMOLOGACAO==='true'){
  const cfg=configuracaoHomologacao(env),allowed=clienteHomologacaoPermitido(event.phone,env)||event.fromMe&&cfg.store&&commercialPhoneAliases(cfg.store).includes(event.phone);
  if(input.dry_run!==true||!allowed)throw Error('inbound_homologation_refused');
 }
 if(env.NEXORA_HOMOLOGACAO!=='true'&&input.dry_run===true)throw Error('inbound_dry_run_refused');
 const owner='receiver:'+randomUUID();
 const plan=await transaction(pool,async client=>{
  const company=await companyFor(client,event.instance,input.company);
  if(event.fromMe){
   if(event.stale)return {result:{kind:'IGNORED_STALE_EVENT',real_sends:0}};
   return {result:{...await observeCompanyMessage(client,{...event.outgoing,companyId:company.id,instanceVerified:true},now()),company:company.slug,real_sends:0}};
  }
  const previous=(await client.query('SELECT * FROM n8n_guard_inbox WHERE business_id=$1 AND message_id=$2',[String(company.id),event.messageId])).rows[0];
  if(event.stale&&previous?.status!=='QUEUED')return {result:{kind:'IGNORED_STALE_EVENT',real_sends:0}};
  const aliases=commercialPhoneAliases(event.phone),conversations=(await client.query('SELECT customer_phone FROM n8n_conversations WHERE business_id=$1 AND customer_phone=ANY($2::text[])',[String(company.id),aliases])).rows;
  if(conversations.length>1)throw Error('inbound_customer_ambiguous');
  const sessions=aliases.flatMap(n=>[n+'_'+company.n8n_instance,n+'_'+company.slug]);
  const memories=(await client.query('SELECT id,session_id,user_id FROM memoria_comercial WHERE company=ANY($1::text[]) AND user_id=ANY($2::text[]) AND session_id=ANY($3::text[]) FOR UPDATE',[[company.slug,company.n8n_instance],aliases,sessions])).rows;
  if(memories.length>1)return {result:{kind:'REQUIRES_REVIEW',company:company.slug,real_sends:0}};
  const phone=conversations[0]?.customer_phone||memories[0]?.user_id||aliases.reduce((a,b)=>a.length<b.length?a:b);
  if(previous&&(previous.customer_phone!==phone||previous.payload?.mensagem!==event.text))throw Error('inbound_mid_identity_conflict');
  const settings=(await client.query('SELECT sends_enabled FROM nexora_commercial_settings WHERE empresa_id=$1',[company.id])).rows[0];
  if(!settings)throw Error('inbound_commercial_settings_required');
  if(env.NEXORA_HOMOLOGACAO==='true'&&settings.sends_enabled)throw Error('inbound_homologation_refused');
  if(settings.sends_enabled!==true&&env.NEXORA_HOMOLOGACAO!=='true')return {result:{kind:'SENDS_DISABLED',company:company.slug,real_sends:0}};
  const p={business_id:String(company.id),company:company.slug,numero:phone,user_id:phone,session_id:phone+'_'+company.n8n_instance,
   raw_instance:company.n8n_instance,evolution_instance:company.n8n_instance,source_verified:true,is_direct_message:true,has_supported_message:true,
   fromMe:false,event_type:'messages.upsert',store_authorized:false,message_id:event.messageId,mensagem:event.text,mensagem_original:event.text,tipo_mensagem:'texto'};
  // Fold a single unambiguous legacy session into the instance namespace without
  // changing human flags, timestamps, order data or the original customer identity.
  if(memories[0]&&memories[0].session_id!==p.session_id){
   if((await client.query('SELECT id FROM memoria_comercial WHERE session_id=$1',[p.session_id])).rows.length)throw Error('inbound_memory_identity_conflict');
   await client.query('UPDATE memoria_comercial SET session_id=$2 WHERE id=$1',[memories[0].id,p.session_id]);
  }
  const policy=await commercialBotPolicy(client,company.id,phone,now());
  const entered=(await client.query('SELECT nexora_guard_enter_commercial($1::jsonb,$2) result',[JSON.stringify(p),owner])).rows[0].result;
  const action=entered.session_guard?.action;
  if(action!=='PROCESS')return {result:{kind:policy.review_required?'REQUIRES_REVIEW':action||'REQUIRES_REVIEW',company:company.slug,needs_retry:action==='WAIT',real_sends:0}};
  return {company,p,owner};
 });
 if(plan.result)return plan.result;
 if(input.defer===true)return {kind:'READY',company:plan.company.slug,work:{instance:plan.company.n8n_instance,company:plan.company.slug,owner:plan.owner,source_message_id:plan.p.message_id},real_sends:0};
 return processPlan(pool,input,plan,{env,fetchImpl,now});
}

// Enqueue is durable before n8n acknowledges Evolution. Processing can only use
// the persisted owner and source packet; arbitrary callback content is not replayed.
export async function processQueuedCommercialMessage(pool,input,{env=process.env,fetchImpl=fetch,now=()=>new Date()}={}){
 const work=input?.work;
 if(!work||!['instance','company','owner','source_message_id'].every(k=>identifier(work[k])))throw Error('inbound_work_identity');
 const plan=await transaction(pool,async c=>{
  const company=await companyFor(c,work.instance,work.company);
  const row=(await c.query("SELECT * FROM n8n_guard_inbox WHERE business_id=$1 AND message_id=$2 AND owner=$3 FOR UPDATE",[String(company.id),work.source_message_id,work.owner])).rows[0];
  if(row?.status==='DONE'||row?.status==='IGNORED')return {result:{kind:'IGNORE_DUPLICATE',company:company.slug,real_sends:0}};
  if(row?.status==='REVIEW')return {result:{kind:'REQUIRES_REVIEW',company:company.slug,real_sends:0}};
  if(row?.payload?.receiver_worker_started===true)return {result:{kind:'IGNORE_IN_FLIGHT',company:company.slug,real_sends:0}};
  const conversation=(await c.query('SELECT processing_owner,processing_message_id,processing_until FROM n8n_conversations WHERE business_id=$1 AND customer_phone=$2 FOR UPDATE',[String(company.id),row?.customer_phone||''])).rows[0];
  if(!row||row.status!=='PROCESSING'||conversation?.processing_owner!==work.owner||conversation.processing_message_id!==work.source_message_id||new Date(conversation.processing_until)<=new Date(now()))throw Error('inbound_work_not_live');
  const data=row.payload;
  if(data?.fromMe!==false||data.store_authorized!==false||data.raw_instance!==company.n8n_instance||data.company!==company.slug||typeof data.mensagem!=='string')throw Error('inbound_work_source');
  if(env.NEXORA_HOMOLOGACAO==='true'&&(input.dry_run!==true||!clienteHomologacaoPermitido(row.customer_phone,env)))throw Error('inbound_homologation_refused');
  if(env.NEXORA_HOMOLOGACAO!=='true'&&input.dry_run===true)throw Error('inbound_dry_run_refused');
  const p={business_id:String(company.id),company:company.slug,numero:row.customer_phone,user_id:row.customer_phone,session_id:row.session_id,message_id:row.message_id,
   raw_instance:company.n8n_instance,evolution_instance:company.n8n_instance,source_verified:true,is_direct_message:true,has_supported_message:true,fromMe:false,event_type:'messages.upsert',store_authorized:false,mensagem:data.mensagem,mensagem_original:data.mensagem,tipo_mensagem:'texto'};
  await c.query("UPDATE n8n_guard_inbox SET payload=jsonb_set(payload,'{receiver_worker_started}','true'::jsonb),updated_at=now() WHERE business_id=$1 AND message_id=$2 AND owner=$3",[String(company.id),work.source_message_id,work.owner]);
  return {company,p,owner:work.owner};
 });
 if(plan.result)return plan.result;
 return processPlan(pool,input,plan,{env,fetchImpl,now});
}

async function processPlan(pool,input,plan,{env,fetchImpl,now}){
 const {company,p,owner}=plan;
 try{
  const response=await transaction(pool,async client=>{
   const fresh=await companyFor(client,company.n8n_instance,company.slug);
   const current=(await client.query('SELECT processing_owner,processing_message_id FROM n8n_conversations WHERE business_id=$1 AND customer_phone=$2 FOR UPDATE',[p.business_id,p.numero])).rows[0];
   if(current?.processing_owner!==owner||current.processing_message_id!==p.message_id)throw Error('inbound_owner_lost');
   const reference=catalogReference(p.mensagem),base={company:fresh.slug,instance:fresh.n8n_instance,owner,source_message_id:p.message_id,dry_run:input.dry_run===true};
   if(!(await commercialBotPolicy(client,fresh.id,p.numero,now())).bot_enabled)return {...base,kind:'IGNORE_HUMAN_MODE',replies:[]};
   if(reference?.invalid)return {...base,replies:[{reply_kind:'BOT_REPLY',text:'Não consegui conferir essa referência. Abra a confirmação do catálogo desta loja ou peça ajuda à equipe.'}]};
   if(reference?.type==='ORDER'){
    const order=(await client.query("SELECT * FROM pedidos WHERE company=$1 AND pedido_id=$2 AND regexp_replace(coalesce(telefone,''),'[^0-9]','','g')=ANY($3::text[]) AND status IN ('confirmado','finalizado') AND nullif(btrim(client_order_key),'') IS NOT NULL AND criado_em BETWEEN now()-interval '7 days' AND now()+interval '1 minute' FOR UPDATE",[fresh.slug,reference.id,commercialPhoneAliases(p.numero)])).rows[0];
    if(!order)return {...base,replies:[{reply_kind:'BOT_REPLY',text:'Não encontrei esse pedido recente para este WhatsApp nesta loja. A equipe pode conferir sua confirmação.'}]};
    if(order.enviado_cozinha===true)return {...base,kind:'ORDER_ALREADY_NOTIFIED',replies:[]};
    const items=(await client.query('SELECT * FROM pedido_itens WHERE pedido_id=$1 ORDER BY id',[order.pedido_id])).rows;
    await saveMemory(client,fresh,p,{order:{...order,itens:items}});
    return {...base,orderId:order.pedido_id,replies:receiptMessages(fresh,order,items)};
   }
   if(reference?.type==='QUOTE'){
    const quote=(await client.query("SELECT * FROM solicitacoes_orcamento WHERE empresa_id=$1 AND referencia=$2 AND regexp_replace(coalesce(telefone,''),'[^0-9]','','g')=ANY($3::text[]) AND status IN ('novo','em_atendimento') FOR UPDATE",[fresh.id,reference.id,commercialPhoneAliases(p.numero)])).rows[0];
    if(!quote)return {...base,replies:[{reply_kind:'BOT_REPLY',text:'Não encontrei esse orçamento para este WhatsApp nesta loja. A equipe pode conferir a referência.'}]};
    if(!quote.atendimento_iniciado_em){
     const intake=await startQuoteIntake(client,fresh,p,{quote,now:now()});
     return {...base,kind:'QUOTE_INTAKE_STARTED',replies:intake.alreadyAsked?[]:[{reply_kind:'BOT_REPLY',text:quoteIntakeQuestion(quote)}]};
    }
    await prepareQuoteMessages(client,fresh.id,quote.referencia,now());
    await client.query('SELECT nexora_guard_handoff($1::jsonb,$2)',[JSON.stringify(p),owner]);
    await saveMemory(client,fresh,p,{human:true});
    return {...base,kind:'QUOTE_LINKED',replies:[]};
   }
   const text=normalized(p.mensagem),choice=menu(fresh).find(i=>String(i.number)===text),action=normalized(choice?.action);
   const wantsHuman=['humano','atendimento','atendente','falar com atendente'].includes(text)||['humano','atendimento'].includes(action);
   const intake=await readQuoteIntake(client,fresh,p);
   if(intake&&!wantsHuman&&(action==='orcamento'||['orcamento','cotacao','personalizado','personalizados'].includes(text)))return {...base,kind:'QUOTE_INTAKE_STARTED',replies:[{reply_kind:'BOT_REPLY',text:quoteIntakeQuestion(intake.quote)}]};
   const navigation=['catalogo','pedido','cardapio','comprar','ver_catalogo','fazer_pedido'].includes(action)||['catalogo','cardapio','pedido','comprar'].includes(text);
   if(intake&&!wantsHuman&&(navigation||['menu','inicio','oi','ola'].includes(text)))return {...base,menu:true,replies:[{reply_kind:'BOT_MENU',text:navigation?`Escolha os produtos e as opções no catálogo da ${fresh.nome}:\n${catalogUrl(fresh,env)}`:menuMessage(fresh,env)}]};
   if(intake){
    await completeQuoteIntake(client,fresh,p,intake,{skip:wantsHuman,now:now()});
    await client.query('SELECT nexora_guard_handoff($1::jsonb,$2)',[JSON.stringify(p),owner]);
    await saveMemory(client,fresh,p,{human:true});
    return {...base,kind:'QUOTE_DETAILS_COLLECTED',replies:[{reply_kind:'BOT_HANDOFF_ACK',text:wantsHuman?'Certo. Nossa equipe continuará o atendimento por aqui.':'Recebemos as informações do seu orçamento. Nossa equipe vai analisar e continuará a negociação por aqui. O valor final será confirmado pela equipe.'}]};
   }
   if(!wantsHuman&&quoteIntakeRequested(text,action)){
    const started=await startQuoteIntake(client,fresh,p,{now:now()});
    return {...base,kind:'QUOTE_INTAKE_STARTED',replies:started.alreadyAsked?[]:[{reply_kind:'BOT_REPLY',text:quoteIntakeQuestion(started.quote)}]};
   }
   if(wantsHuman){
    await client.query('SELECT nexora_guard_handoff($1::jsonb,$2)',[JSON.stringify(p),owner]);
    await saveMemory(client,fresh,p,{human:true});
    return {...base,replies:[{reply_kind:'BOT_HANDOFF_ACK',text:'Recebemos seu pedido de atendimento. Nossa equipe vai continuar a conversa por aqui assim que possível.'},
     {reply_kind:'STORE_NOTICE',text:`ATENDIMENTO SOLICITADO — ${fresh.nome}\nCliente: https://wa.me/${p.numero}\nResponda pelo WhatsApp da empresa.`}]};
   }
   if(['catalogo','pedido','cardapio','comprar','ver_catalogo','fazer_pedido'].includes(action)||['catalogo','cardapio','pedido','comprar'].includes(text))return {...base,menu:true,replies:[{reply_kind:'BOT_MENU',text:`Escolha os produtos e as opções no catálogo da ${fresh.nome}:\n${catalogUrl(fresh,env)}\nAo concluir, envie pelo WhatsApp a referência exibida na confirmação.`}]};
   return {...base,menu:true,replies:[{reply_kind:'BOT_MENU',text:menuMessage(fresh,env)}]};
  });
  const results=[];
  for(const reply of response.replies){
   const result=await dispatchGuardReply(pool,{...response,...reply,part:results.length},{env,fetchImpl,now,receiptOrderId:response.orderId||null});
   results.push(result);
   if(!(result.accepted||result.kind==='SIMULATED'))break;
  }
  const succeeded=results.length===response.replies.length&&results.every(r=>r.accepted||r.kind==='SIMULATED');
  const humanCancelled=results.length>0&&results.every(r=>!r.real_sends&&['IGNORED_HUMAN_MODE','CANCELLED_BEFORE_HTTP'].includes(r.kind));
  const total=results.reduce((n,r)=>n+(r.real_sends||0),0);
  await transaction(pool,async client=>{
   await companyFor(client,company.n8n_instance,company.slug);
   if(succeeded&&response.orderId&&results.every(r=>r.accepted))await client.query('UPDATE pedidos SET enviado_cozinha=true,enviado_cozinha_em=coalesce(enviado_cozinha_em,now()),erro_envio_cozinha=NULL WHERE pedido_id=$1 AND company=$2',[response.orderId,company.slug]);
   const finished=(await client.query('SELECT nexora_guard_finish($1,$2,$3) ok',[owner,succeeded||humanCancelled?'DONE':'REVIEW',succeeded&&response.menu===true])).rows[0].ok;
   if(!finished)throw Error('inbound_finish_owner_lost');
  });
  return {kind:humanCancelled?'IGNORE_HUMAN_MODE':succeeded?response.kind||'PROCESSED':'REQUIRES_REVIEW',company:company.slug,real_sends:total,simulated_sends:results.reduce((n,r)=>n+(r.simulated_sends||0),0),delivery_confirmed:false};
 }catch(error){
  const human=error.message==='inbound_memory_human';
  await transaction(pool,async c=>{await companyFor(c,company.n8n_instance,company.slug);await c.query("SELECT nexora_guard_finish($1,$2,false)",[owner,human?'DONE':'REVIEW']);}).catch(()=>{});
  if(human)return {kind:'IGNORE_HUMAN_MODE',company:company.slug,real_sends:0};
  throw error;
 }
}
