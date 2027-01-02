import {randomUUID} from 'node:crypto';
import {commercialPhoneAliases,prepareQuoteMessages} from './quoteAttendance.mjs';

const stage='coletando_detalhes_orcamento';
const normalize=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
const open=q=>q&&['novo','em_atendimento'].includes(q.status)&&!q.atendimento_iniciado_em;
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
function assertMemory(row,company,p){
 if(row&&(![company.slug,company.n8n_instance].includes(row.company)||!commercialPhoneAliases(p.numero).includes(row.user_id)))throw Error('inbound_memory_identity_conflict');
 if(row&&(row.precisa_humano||row.lead_stage==='aguardando_atendimento_humano'))throw Error('inbound_memory_human');
 if(row?.pedido_atual!=null&&!object(row.pedido_atual))throw Error('inbound_memory_shape');
}
export function quoteIntakeRequested(text,action){
 const value=normalize(text);
 return normalize(action)==='orcamento'||/^(?:quero |gostaria de |preciso de |solicitar |fazer |um |uma )*(?:orcamento|cotacao|personalizados?)(?:\b|$)/.test(value);
}
export function quoteIntakeQuestion(quote){
 const hasItems=Array.isArray(quote.itens)&&quote.itens.length>0;
 return hasItems
  ? 'Já recebemos os produtos, quantidades e opções do catálogo. Para adiantar seu orçamento, conte os detalhes da personalização que ainda faltam e para quando precisa. Se preferir conversar diretamente com a equipe, escreva "atendente".'
  : 'Para adiantar seu orçamento, diga o produto ou serviço, a quantidade, os detalhes desejados e para quando precisa. Pode enviar tudo em uma mensagem. Se preferir conversar diretamente com a equipe, escreva "atendente".';
}
export async function readQuoteIntake(client,company,p){
 const row=(await client.query('SELECT * FROM memoria_comercial WHERE session_id=$1 FOR UPDATE',[p.session_id])).rows[0];
 assertMemory(row,company,p);
 if(row?.lead_stage!==stage||!object(row.pedido_atual?._quote_intake)||row.pedido_atual._quote_intake.status!=='WAITING_DETAILS')return null;
 const quote=(await client.query("SELECT * FROM solicitacoes_orcamento WHERE empresa_id=$1 AND referencia=$2 AND regexp_replace(coalesce(telefone,''),'[^0-9]','','g')=ANY($3::text[]) FOR UPDATE",[company.id,row.pedido_atual._quote_intake.reference,commercialPhoneAliases(p.numero)])).rows[0];
 return open(quote)?{row,quote}:null;
}
export async function startQuoteIntake(client,company,p,{quote=null,now=new Date()}={}){
 const row=(await client.query('SELECT * FROM memoria_comercial WHERE session_id=$1 FOR UPDATE',[p.session_id])).rows[0];assertMemory(row,company,p);
 if(!quote){
  const key='whatsapp-intake:'+p.message_id;
  quote=(await client.query('SELECT * FROM solicitacoes_orcamento WHERE empresa_id=$1 AND client_order_key=$2 FOR UPDATE',[company.id,key])).rows[0];
  if(!quote)quote=(await client.query(`INSERT INTO solicitacoes_orcamento(empresa_id,session_id,cliente,telefone,itens,observacao,status,referencia,client_order_key,valor_minimo)
   VALUES($1,$2,'Cliente do WhatsApp',$3,'[]'::jsonb,$4,'novo',$5,$6,NULL) RETURNING *`,[company.id,p.session_id,p.numero,'Solicitação inicial pelo WhatsApp: '+p.mensagem,'ORC-'+randomUUID(),key])).rows[0];
 }
 if(!open(quote)||quote.empresa_id!==company.id||!commercialPhoneAliases(p.numero).includes(String(quote.telefone||'').replace(/\D/g,'')))throw Error('inbound_intake_quote_identity');
 const prior=row?.pedido_atual?._quote_intake;
 if(prior?.reference===quote.referencia&&prior.status==='WAITING_DETAILS')return {quote,alreadyAsked:true};
 const data={...(row?.pedido_atual||{itens:[],total:0}),_quote_intake:{reference:quote.referencia,status:'WAITING_DETAILS',asked_by_mid:p.message_id,asked_at:new Date(now).toISOString()}};
 if(row)await client.query(`UPDATE memoria_comercial SET company=$3,precisa_humano=false,intent='orcamento',lead_stage=$4,ultima_acao='aguardando_detalhes_orcamento',pedido_atual=$5::jsonb,updated_at=$6 WHERE session_id=$1 AND user_id=$2`,[p.session_id,row.user_id,company.slug,stage,JSON.stringify(data),now]);
 else await client.query(`INSERT INTO memoria_comercial(session_id,user_id,company,precisa_humano,intent,lead_stage,ultima_acao,pedido_atual,updated_at)
  VALUES($1,$2,$3,false,'orcamento',$4,'aguardando_detalhes_orcamento',$5::jsonb,$6)`,[p.session_id,p.numero,company.slug,stage,JSON.stringify(data),now]);
 await prepareQuoteMessages(client,company.id,quote.referencia,now);
 return {quote,alreadyAsked:false};
}
export async function completeQuoteIntake(client,company,p,intake,{skip=false,now=new Date()}={}){
 const {quote,row}=intake;assertMemory(row,company,p);
 if(!open(quote))throw Error('inbound_intake_not_open');
 const details=skip?'Cliente preferiu atendimento direto.':String(p.mensagem||'').trim();
 if(!details||details.length>4000||details.includes('\0'))throw Error('inbound_intake_details_invalid');
 const eventKey=quote.referencia+':details:'+p.message_id;
 const added=(await client.query(`INSERT INTO nexora_commercial_events(empresa_id,quote_id,event_key,kind,actor,created_at)
  VALUES($1,$2,$3,$4,'whatsapp_customer',$5) ON CONFLICT DO NOTHING RETURNING id`,[company.id,quote.id,eventKey,skip?'QUOTE_INTAKE_SKIPPED':'QUOTE_DETAILS_COLLECTED',now])).rows.length;
 if(!added)return {quote,duplicate:true};
 const note=[quote.observacao,'Informações para o atendimento: '+details].filter(Boolean).join('\n\n');
 await client.query('UPDATE solicitacoes_orcamento SET observacao=$3,atualizado_em=$4 WHERE empresa_id=$1 AND id=$2',[company.id,quote.id,note,now]);
 const state={...row.pedido_atual,_quote_intake:{...row.pedido_atual._quote_intake,status:skip?'SKIPPED':'COMPLETED',details,completed_by_mid:p.message_id,completed_at:new Date(now).toISOString()}};
 await client.query('UPDATE memoria_comercial SET pedido_atual=$3::jsonb,ultima_acao=$4,updated_at=$5 WHERE session_id=$1 AND user_id=$2',[p.session_id,row.user_id,JSON.stringify(state),skip?'orcamento_encaminhado_sem_detalhes':'cliente_enviou_detalhes_orcamento',now]);
 const summary=(Array.isArray(quote.itens)?quote.itens:[]).map(i=>`${i.quantidade}x ${i.nome_produto||'Item'}${Object.keys(i.variacoes_escolhidas||{}).length?' ('+Object.entries(i.variacoes_escolhidas).map(([k,v])=>`${k}: ${v}`).join(', ')+')':''}`).join('\n');
 const full=`INFORMAÇÕES PARA O ORÇAMENTO\n${quote.referencia}\nCliente: ${quote.cliente}\n${summary}\n${details}`;
 const body=full.length>3500?full.slice(0,3450)+'\nDetalhes completos no painel.':full;
 const text=body+`\nAtender: https://wa.me/${p.numero}`;
 // A pending initial store notice can include the details before its first send.
 // Otherwise enqueue one supplemental notice; no direct HTTP or retry occurs here.
 const pending=(await client.query(`UPDATE nexora_commercial_outbox SET body=$3,updated_at=$4 WHERE empresa_id=$1 AND quote_id=$2
  AND kind='QUOTE_STORE' AND dedupe_key=$5 AND status='QUEUED' AND provider_message_id IS NULL RETURNING id`,[company.id,quote.id,text,now,quote.referencia+':store'])).rows.length;
 if(!pending)await client.query(`INSERT INTO nexora_commercial_outbox(empresa_id,quote_id,kind,dedupe_key,destination,body,created_at,updated_at)
  VALUES($1,$2,'QUOTE_STORE',$3,$4,$5,$6,$6) ON CONFLICT DO NOTHING`,[company.id,quote.id,eventKey,company.n8n_kitchen_whatsapp||company.whatsapp,text,now]);
 return {quote,duplicate:false};
}
