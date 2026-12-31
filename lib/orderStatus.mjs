import {createHash} from 'node:crypto';
import {commercialPhoneAliases,commercialBotPolicy,settleOutgoingOrigins} from './quoteAttendance.mjs';
import {reserveAutomationOrigin,finishAutomationOrigin,cancelAutomationOrigin} from './automatedMessageOrigin.mjs';
import {canonicalDeliveryType} from './orderValues.mjs';

const actions={
 aceitar:{from:['novo'],to:'em_preparo',date:'preparo_em'},
 pronto:{from:['em_preparo'],to:'pronto',date:'pronto_em'},
 saiu:{from:['pronto'],to:'saiu_entrega',date:'saiu_entrega_em',delivery:true},
 finalizar:{from:['pronto','saiu_entrega'],to:'finalizado',date:'finalizado_em'},
 voltar_preparo:{from:['pronto'],to:'em_preparo',reverse:true},
 voltar_pronto:{from:['saiu_entrega'],to:'pronto',reverse:true}
};
const id=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x1f]/.test(v);
const phone=v=>{let p=String(v||'').replace(/\D/g,'');if(/^\d{10,11}$/.test(p))p='55'+p;return /^55\d{10,11}$/.test(p)?p:null;};
const state=p=>p.status==='finalizado'?'finalizado':String(p.status_preparo||'').trim()||'novo';
async function transaction(pool,fn){
 const c=await pool.connect();
 try{await c.query('BEGIN');const result=await fn(c);await c.query('COMMIT');return result;}
 catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function actorAllowed(c,userId,companyId){
 return (await c.query("SELECT id FROM catalogo_usuarios WHERE id=$1 AND ativo AND (papel='nexora_admin' OR (papel='empresa_admin' AND empresa_id=$2))",[userId,companyId])).rows.length===1;
}
export function orderStatusMessage(action,order,company){
 const n=order.numero_sequencial??order.numero_dia;
 const label=Number.isSafeInteger(Number(n))&&Number(n)>0?' #'+n:'';
 const name=String(company.nome||'loja').trim();
 if(action==='aceitar')return `Seu pedido${label} foi aceito pela ${name}. A equipe está preparando seu pedido.`;
 if(action==='pronto'){
  const delivery=canonicalDeliveryType(order.entrega_retirada);
  return delivery==='entrega'?`Seu pedido${label} está pronto. Aguarde a saída para entrega.`:delivery==='retirada'?`Seu pedido${label} está pronto para retirada na ${name}.`:`Seu pedido${label} está pronto. Combine o recebimento com a ${name}.`;
 }
 if(action==='saiu')return `Seu pedido${label} saiu para entrega.`;
 if(action==='finalizar')return `Pedido${label} finalizado. A ${name} agradece a preferência.`;
 return null;
}
async function locks(c,input){
 const company=(await c.query('SELECT id,slug,nome,n8n_instance FROM catalogo_empresas WHERE id=$1 AND ativo AND NOT coalesce(bloqueado,false) FOR UPDATE',[input.companyId])).rows[0];
 if(!company||!await actorAllowed(c,input.userId,company.id))throw Error('order_status_forbidden');
 const order=(await c.query('SELECT p.*,coalesce(p.atualizado_em,p.criado_em)::text AS status_revision FROM pedidos p WHERE p.pedido_id=$1 AND p.company=$2 FOR UPDATE',[input.orderId,company.slug])).rows[0];
 if(!order)throw Error('order_status_not_found');
 return {company,order};
}

// Only authenticated panel actions call this function. It never accepts a caller's
// phone, company slug, provider instance, message text or user role as authority.
export async function updatePanelOrderStatus(pool,input,{env=process.env,fetchImpl=fetch,now=()=>new Date()}={}){
 const rule=actions[input.action];
 if(!rule||!id(input.orderId)||!Number.isSafeInteger(input.companyId)||input.companyId<=0||!Number.isSafeInteger(input.userId)||input.userId<=0)throw Error('order_status_invalid_input');
 const plan=await transaction(pool,async c=>{
  const {company,order}=await locks(c,input),current=state(order);
  if(current===rule.to)return {result:{changed:false,company:company.slug,state:current,notification:'NO_CHANGE',real_sends:0}};
  if(!rule.from.includes(current)||!['novo','confirmado'].includes(String(order.status||''))||rule.delivery&&canonicalDeliveryType(order.entrega_retirada)!=='entrega')throw Error('order_status_invalid_transition');
  const dateClause=rule.date?`,${rule.date}=coalesce(${rule.date},$5)`:'';
  const updated=(await c.query(`UPDATE pedidos SET status=$3,status_preparo=$4,atualizado_em=clock_timestamp()${dateClause} WHERE pedido_id=$1 AND company=$2 RETURNING atualizado_em::text AS revision`,[order.pedido_id,company.slug,rule.to==='finalizado'?'finalizado':'confirmado',rule.to,...(rule.date?[now()]:[])])).rows[0];
  const target=phone(order.telefone);
  if(input.action==='finalizar'&&target){
   const sessions=[order.session_id,...commercialPhoneAliases(target).flatMap(p=>[p+'_'+company.n8n_instance,p+'_'+company.slug])].filter(Boolean);
   await c.query(`UPDATE memoria_comercial SET pedido_id=NULL,pedido_atual='{"itens":[],"total":0}'::jsonb,
    lead_stage=CASE WHEN coalesce(precisa_humano,false) OR lead_stage='aguardando_atendimento_humano' THEN lead_stage ELSE 'menu_principal' END,
    intent=CASE WHEN coalesce(precisa_humano,false) OR lead_stage='aguardando_atendimento_humano' THEN intent ELSE 'conversa' END,
    ultima_acao='pedido_finalizado',tipo_entrega=NULL,endereco_entrega=NULL,latitude_entrega=NULL,longitude_entrega=NULL,produto_pendente=NULL,updated_at=$5
    WHERE company=ANY($1::text[]) AND pedido_id=$2 AND session_id=ANY($3::text[]) AND user_id=ANY($4::text[])`,[[company.slug,company.n8n_instance],order.pedido_id,sessions,commercialPhoneAliases(target),now()]);
  }
  const result={changed:true,company:company.slug,state:rule.to,notification:'NO_NOTICE',real_sends:0};
  if(rule.reverse)return {result};
  const enabled=(await c.query('SELECT sends_enabled FROM nexora_commercial_settings WHERE empresa_id=$1',[company.id])).rows[0]?.sends_enabled===true;
  if(!enabled||env.NEXORA_HOMOLOGACAO==='true')return {result:{...result,notification:'SENDS_DISABLED'}};
  if(!target||!id(company.n8n_instance))return {result:{...result,notification:'CONFIGURATION_REQUIRED'}};
  if(!(await commercialBotPolicy(c,company.id,target,now())).bot_enabled)return {result:{...result,notification:'HUMAN_OR_REVIEW'}};
  const sourceKey='panel_status:'+createHash('sha256').update(JSON.stringify([company.id,order.pedido_id,input.action,current,order.status_revision])).digest('hex');
  const origin=await reserveAutomationOrigin(c,{companyId:company.id,destination:target,aliases:commercialPhoneAliases(target),purpose:'ORDER_STATUS',sourceKey},now());
  if(!origin.created)return {result:{...result,notification:origin.reason||'DUPLICATE'}};
  return {company,order,target,revision:updated.revision,intent:origin.intent,text:orderStatusMessage(input.action,order,company),result};
 });
 if(!plan.intent)return plan.result;
 let httpStarted=false,accepted=false,providerMessageId=null;
 try{
  const base=new URL(env.EVOLUTION_API_URL);
  if(!['https:','http:'].includes(base.protocol)||base.username||base.password||base.search||base.hash||!env.EVOLUTION_API_KEY)throw Error('order_status_transport_configuration');
  const root=base.href.replace(/\/$/,''),instance=encodeURIComponent(plan.company.n8n_instance),headers={apikey:env.EVOLUTION_API_KEY,'Content-Type':'application/json'};
  const health=await fetchImpl(root+'/instance/connectionState/'+instance,{headers,signal:AbortSignal.timeout(10000)}),connection=await health.json();
  if(!health.ok||connection?.instance?.state!=='open'||connection.instance.instanceName&&connection.instance.instanceName!==plan.company.n8n_instance)throw Error('order_status_instance_not_open');
  const allowed=await transaction(pool,async c=>{
   const {company,order}=await locks(c,input);
   const enabled=(await c.query('SELECT sends_enabled FROM nexora_commercial_settings WHERE empresa_id=$1',[company.id])).rows[0]?.sends_enabled===true;
   const policy=await commercialBotPolicy(c,company.id,plan.target,now(),{ignoreIntent:plan.intent.id});
   const valid=enabled&&policy.bot_enabled&&state(order)===rule.to&&order.status_revision===plan.revision&&phone(order.telefone)===plan.target&&company.n8n_instance===plan.company.n8n_instance&&new Date(now()).getTime()-new Date(plan.intent.created_at).getTime()<120000;
   if(!valid){await cancelAutomationOrigin(c,company.id,plan.intent.id,'STATE_CHANGED_BEFORE_HTTP',now());await settleOutgoingOrigins(c,company.id,plan.target,now());}
   return valid;
  });
  if(!allowed)return {...plan.result,notification:'CANCELLED_BEFORE_HTTP'};
  httpStarted=true;
  const response=await fetchImpl(root+'/message/sendText/'+instance,{method:'POST',headers,signal:AbortSignal.timeout(10000),body:JSON.stringify({number:plan.target,text:plan.text})}),receipt=await response.json();
  const jid=String(receipt?.key?.remoteJid||'');
  accepted=response.ok&&receipt?.key?.fromMe===true&&id(receipt?.key?.id)&&/^55\d{10,11}@s\.whatsapp\.net$/.test(jid)&&commercialPhoneAliases(plan.target).includes(jid.split('@')[0]);
  providerMessageId=accepted?receipt.key.id:null;
 }catch{accepted=false;}
 const persisted=await transaction(pool,async c=>{
  const confirmed=await finishAutomationOrigin(c,plan.company.id,plan.intent.id,{accepted,providerMessageId,aliases:commercialPhoneAliases(plan.target)},now());
  await settleOutgoingOrigins(c,plan.company.id,plan.target,now());return confirmed;
 });
 return {...plan.result,notification:persisted?'ACCEPTED':'REVIEW',real_sends:httpStarted?1:0,delivery_confirmed:false};
}
