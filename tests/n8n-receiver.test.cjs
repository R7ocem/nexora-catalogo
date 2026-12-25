'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {PGlite}=require('@electric-sql/pglite');
const ROOT=path.resolve(__dirname,'..'),DB='nexora_multiempresas_homologacao';
const read=name=>fs.readFileSync(path.join(ROOT,name),'utf8');
const build=company=>JSON.parse(read('n8n/homologacao/receiver-'+company+'.json'));
function configure(w,p){
 w=structuredClone(w);const n=w.nodes.find(n=>n.name==='[HOMO] Participantes e Evento');
 for(const [key,value] of [['CLIENTE',p.cliente],['LOJA',p.loja],['NUMERO_INSTANCIA',p.instancia]])n.parameters.jsCode=n.parameters.jsCode.replace("const "+key+" = '';",'const '+key+' = '+JSON.stringify(value)+';');
 n.parameters.jsCode=n.parameters.jsCode.replace('const LOJA_TESTE_AUTORIZADA = false;','const LOJA_TESTE_AUTORIZADA = '+(p.loja_autorizada_teste_simulado===true)+';');
 return w;
}
const cliente='5511999990001',loja='5511999990002',instancia='5511999990009',foreign='5511999990003';
const canonical={savore:'savoregourmet','viva-festas':'vivafestas'},db=new PGlite(),checks=[];
let seq=0,lib,replyGateway,parseOutgoing,lastOutputs,lastHTTP=[];
const event=(text='NEXORAHOMO',opts={})=>({headers:{authorization:'PRIVACY_SENTINEL'},body:{apikey:'PRIVACY_SENTINEL',event:'MESSAGES_UPSERT',instance:'nexora-teste',...opts.body,data:{key:{id:opts.id||'LAB-'+(++seq),remoteJid:(opts.phone||cliente)+'@s.whatsapp.net',fromMe:false,...opts.key},message:{conversation:text},pushName:'PRIVACY_SENTINEL',messageTimestamp:Math.floor(Date.now()/1000)}}});
const check=async(name,fn)=>{await fn();checks.push({name,result:'PASS'});};
async function run(company,payload,options={}){
 const w=options.empty?build(company):configure(build(company),{cliente,loja,instancia,loja_autorizada_teste_simulado:false});
 const nodes=Object.fromEntries(w.nodes.map(n=>[n.name,n])),outputs=new Map(),ports=new Map(),execution={id:'multi-lab-'+(++seq)};lastOutputs=outputs;lastHTTP=[];
 const selected=(name,branch=0)=>ports.get(name)?.[branch]||[];
 const get=name=>({isExecuted:outputs.has(name),first:(branch=0)=>selected(name,branch)[0],all:(branch=0)=>selected(name,branch)});
 const input=items=>({first:()=>items[0],all:()=>items});
 const value=(v,items)=>typeof v==='string'&&v.startsWith('={{')?new Function('$json','$execution','$','$input','return ('+v.slice(3,-2)+');')(items[0]?.json,execution,get,input(items)):v;
 async function visit(name,items,depth=0){
  assert(depth<250,'Unexpected loop');const n=nodes[name];let out=[],port=0;
  try{
   if(n.type.endsWith('.webhook'))out=[{json:payload}];
   else if(n.type.endsWith('.respondToWebhook')){const ack=JSON.parse(value(n.parameters.responseBody,items));assert.equal(ack.envios_reais,0);out=items;}
   else if(n.type.endsWith('.code'))out=new Function('$input','$json','$execution','$',n.parameters.jsCode)(input(items),items[0]?.json,execution,get);
   else if(n.type.endsWith('.if')){port=n.parameters.conditions.conditions.every(c=>value(c.leftValue,items)===true)?0:1;out=items;}
   else if(n.type.endsWith('.wait')){assert(options.onWait,'Unexpected wait');await options.onWait();out=items;}
   else if(n.type.endsWith('.postgres')){
    let sql=n.parameters.query;const args=value(n.parameters.options.queryReplacement,items);
    assert.equal(Math.max(0,...[...sql.matchAll(/\$(\d+)\b/g)].map(m=>Number(m[1]))),args.length,'Bind count '+name);
    const literals=[];for(const v of args)literals.push((await db.query('SELECT quote_nullable($1::text) q',[v==null?null:typeof v==='object'?JSON.stringify(v):String(v)])).rows[0].q);
    sql=sql.replace(/\$(\d+)\b/g,(_,i)=>literals[Number(i)-1]).replaceAll('current_database()',"'"+(options.database||DB)+"'");
    out=(await db.exec(sql)).flatMap(r=>r.rows.map(json=>({json})));if(!out.length&&n.alwaysOutputData)out=[{json:{}}];
   }else if(n.type.endsWith('.httpRequest')){
    const body=value(n.parameters.jsonBody,items);lastHTTP.push(body);
    assert(!JSON.stringify(body).includes('PRIVACY_SENTINEL'));assert.equal(n.retryOnFail,false);
    if(options.httpFailure)throw Error('HTTP_UNAVAILABLE_TEST');
    if(body.action==='guard_replies'){
 const pool={connect:async()=>({query:(...args)=>db.query(...args),release(){}})};
 const env={NEXORA_HOMOLOGACAO:'true',DATABASE_URL:'postgres://fake@ci/'+DB,AUTH_SECRET:'A'.repeat(64),N8N_CATALOG_TOKEN:'B'.repeat(64),HOMO_WHATSAPP_DESTINO:instancia,HOMO_CLIENTE_WHATSAPP:cliente,HOMO_LOJA_WHATSAPP:loja};
 out=[{json:await replyGateway.dispatchGuardReplies(pool,body,{env,fetchImpl:async()=>{throw Error('REAL_HTTP_FORBIDDEN');}})}];
 }else if(options.badPolicy&&body.action==='policy'){out=[{json:{mode:'BOT',bot_enabled:'true'}}];}
    else{
     const identity=(await db.query('SELECT id,slug FROM catalogo_empresas WHERE n8n_instance=$1',[body.instance])).rows;
     assert.equal(identity.length,1);const c=identity[0];assert.equal(c.slug,company);if(body.company)assert.equal(body.company,company);
     out=[{json:body.action==='policy'?await lib.commercialBotPolicy(db,c.id,body.customer_phone):await lib.observeCompanyMessage(db,{...parseOutgoing(body),companyId:c.id,instanceVerified:true})}];
    }
   }else throw Error('Unsupported node '+n.type);
  }catch(error){if(n.onError==='continueErrorOutput'){port=1;out=[{json:{error:error.message}}];}else throw Error(name+': '+error.message,{cause:error});}
  outputs.set(name,out);ports.set(name,{[port]:out});for(const e of w.connections[name]?.main?.[port]||[])await visit(e.node,out,depth+1);
 }
 await visit('[EVOLUTION] Receber Savore HOMO',[]);
 const terminals=['[COMERCIAL] Resultado equipe','[COMERCIAL] Silencio humano','[CATALOGO] Resultado Orcamento','[SAVORE] Resultado Seguro','[SAVORE] Preflight Recusado','[SAVORE] Evento Ignorado'];
 const result=terminals.map(n=>outputs.get(n)?.[0]?.json).find(Boolean);assert(result,'Missing result');assert.equal(result.envios_reais,0);
 for(const sentinel of ['PRIVACY_SENTINEL',cliente,loja,foreign])assert(!JSON.stringify(result).includes(sentinel));
 const audits=(await db.query('SELECT summary FROM n8n_homologacao_webhook_audit WHERE execution_id=$1',[execution.id])).rows;
 if(options.empty)assert.equal(audits.length,0);else{assert.equal(audits.length,1);assert.equal(audits[0].summary.status,result.status);assert.equal(audits[0].summary.empresa,company);for(const sentinel of ['PRIVACY_SENTINEL',cliente,loja,foreign,'headers','apikey','remoteJid','mensagem_original'])assert(!JSON.stringify(audits[0].summary).includes(sentinel));if(result.referencia_verificada!==undefined)assert.equal(audits[0].summary.referencia_verificada,result.referencia_verificada);if(result.kind)assert.equal(audits[0].summary.kind,result.kind);}
 return result;
}
async function snapshot(){return (await db.query("SELECT jsonb_build_object('orders',(SELECT jsonb_agg(to_jsonb(p) ORDER BY pedido_id) FROM pedidos p),'items',(SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM pedido_itens i),'stock',(SELECT jsonb_agg(jsonb_build_array(id,stock_quantity) ORDER BY id) FROM catalogo_produtos),'counters',(SELECT jsonb_agg(jsonb_build_array(id,n8n_next_order_number) ORDER BY id) FROM catalogo_empresas)) AS s")).rows[0].s;}
async function quote(company,suffix,phone=cliente){return (await db.query("INSERT INTO solicitacoes_orcamento(empresa_id,cliente,telefone,itens,status,referencia,client_order_key,valor_minimo) SELECT id,'Laboratorio',$2,'[]','novo',$3,$4,10 FROM catalogo_empresas WHERE slug=$1 RETURNING *",[company,phone,'ORC-LAB-'+suffix,'lab-'+suffix])).rows[0];}
async function checkout(company,suffix){let sql=read('tests/fixtures/receiver-checkout.sql').replaceAll("'savore'","'"+company+"'").replaceAll("'savoregourmet'","'"+canonical[company]+"'").replaceAll("'_savore'","'_"+company+"'");return (await db.query(sql,['lab-'+suffix,'CAT-LAB-'+suffix,cliente,loja,true])).rows[0];}
(async()=>{try{
 lib=await import(pathToFileURL(path.join(ROOT,'lib/quoteAttendance.mjs')));replyGateway=await import(pathToFileURL(path.join(ROOT,'lib/guardReplyDispatcher.mjs')));parseOutgoing=(await import(pathToFileURL(path.join(ROOT,'lib/commercialWebhook.mjs')))).companyOutgoingEvent;
 for(const f of ['001_setup.sql','011_inventory.sql','012_smart_inventory.sql','013_orders_panel.sql','016_n8n_multiempresa_base.sql','018_catalog_checkout.sql','019_catalog_quote_checkout.sql','020_quote_attendance_outbox.sql','022_automated_message_origin.sql'])await db.exec(read('sql/'+f).replaceAll('current_database()',"'"+DB+"'"));
 await db.exec(read('tests/fixtures/receiver-memory.sql'));
 await db.exec(read('tests/fixtures/guard-control.sql'));await db.exec(read('tests/fixtures/guard-v12.sql'));
 await db.exec(read('sql/021_commercial_guard_timeout.sql').replaceAll('current_database()',"'"+DB+"'"));
 await db.exec("CREATE TABLE n8n_homologacao_webhook_audit(execution_id text PRIMARY KEY,received_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),summary jsonb NOT NULL CHECK(jsonb_typeof(summary)='object'))");
 await db.exec("TRUNCATE catalogo_empresas CASCADE; INSERT INTO catalogo_empresas(id,nome,slug,n8n_instance,n8n_next_order_number,whatsapp) VALUES(101,'Savore','savore','savoregourmet',115,'5511888880001'),(202,'Viva','viva-festas','vivafestas',77,'5511888880002'); INSERT INTO catalogo_produtos(empresa_id,codigo,nome,preco,track_stock,stock_quantity) VALUES(101,'P1','Produto A',12,true,100),(202,'P1','Produto B',12,true,100);");
 await check('Public profiles inactive and unbound; database refusal on every SQL; no real outbound endpoint',async()=>{
  for(const company of Object.keys(canonical)){const w=build(company);assert.equal(w.active,false);assert(!w.nodes.filter(n=>n.type.endsWith('.postgres')).some(n=>n.credentials));assert.equal(w.nodes.filter(n=>n.type.endsWith('.httpRequest')).length,3);for(const n of w.nodes.filter(n=>n.type.endsWith('.httpRequest')))assert(n.parameters.url.endsWith(':3000/api/n8n/commercial'));}
 });
 await check('Empty configuration does not touch database or API',async()=>{await run('savore',event(),{empty:true});assert(!lastOutputs.has('[DB HOMO] Auditar Recebimento'));assert.equal(lastHTTP.length,0);});
 for(const company of Object.keys(canonical)){
  await check(company+': source maps from trusted profile and ignores forged company/instance overrides',async()=>{const r=await run(company,event('NEXORAHOMO',{body:{company:company==='savore'?'viva-festas':'savore',test_business:{company:'evil',instance:'evil'}}}));assert.equal(r.envios_simulados,1);const e=lastOutputs.get('[HOMO] Entrada Mapeada')[0].json;assert.equal(e.company,company);assert.equal(e.instance,canonical[company]);assert.equal(e.origem_instance,'nexora-teste');});
  await check(company+': rejects groups, other participant, raw commercial instance and outgoing group',async()=>{
   for(const payload of [event('oi',{key:{remoteJid:'1@g.us'}}),event('oi',{phone:foreign}),event('oi',{body:{instance:canonical[company]}}),event('oi',{key:{remoteJid:'1@g.us',fromMe:true}})]){await run(company,payload);assert(!lastOutputs.has('[DB HOMO] Preflight'));assert.equal(lastHTTP.length,0);}
  });
  await check(company+': wrong database and API failure do not reach Guard',async()=>{await assert.rejects(run(company,event(),{database:'nexora'}),/HOMO_BANCO_RECUSADO/);assert(!lastOutputs.has('[DB HOMO] Guard'));await assert.rejects(run(company,event(),{httpFailure:true}),/HTTP_UNAVAILABLE_TEST/);assert(!lastOutputs.has('[DB HOMO] Guard'));await assert.rejects(run(company,event(),{badPolicy:true}),/COMMERCIAL_POLICY_INVALID/);assert(!lastOutputs.has('[DB HOMO] Guard'));});
  const p=await checkout(company,company+'-01');
  await db.query('DELETE FROM n8n_conversations WHERE business_id=$1',[String(company==='savore'?101:202)]);
  await check(company+': checkout restored once without order creation, stock decrement or counter increment',async()=>{const snap=await snapshot();const r=await run(company,event('Pedido NEXORA: '+p.pedido_id,{id:'SAME-CHECKOUT-MID'}));assert.equal(r.status,'NEXORA_HOMO_REAL_PEDIDO_INTEGRADO_OK');assert.equal(r.envios_simulados,2);assert.equal(r.total,24);const after=await snapshot();assert.deepEqual(after.stock,snap.stock);assert.deepEqual(after.items,snap.items);assert.deepEqual(after.counters,snap.counters);assert.equal(after.orders.length,snap.orders.length);const foreignBefore=snap.orders.filter(p=>p.company!==company),foreignAfter=after.orders.filter(p=>p.company!==company);assert.deepEqual(foreignAfter,foreignBefore);});
  await check(company+': duplicate message and new-MID repeated checkout do not renotify',async()=>{let r=await run(company,event('Pedido NEXORA: '+p.pedido_id,{id:'SAME-CHECKOUT-MID'}));assert.equal(r.action,'IGNORE_DUPLICATE');assert.equal(r.envios_simulados,0);r=await run(company,event('Pedido NEXORA: '+p.pedido_id));assert.equal(r.status,'NEXORA_HOMO_REAL_PEDIDO_JA_NOTIFICADO_OK');assert.equal(r.envios_simulados,0);});
  await check(company+': customer cannot execute store command',async()=>{await run(company,event('P'+p.numero_sequencial));assert(!lastOutputs.has('[DB HOMO] Preflight'));});
  await check(company+': authorized store accepts only its scoped order',async()=>{const before=(await snapshot()).orders.filter(p=>p.company!==company);const r=await run(company,event(String(p.numero_sequencial),{phone:loja}));assert.equal(r.status,'NEXORA_HOMO_REAL_COMANDO_LOJA_OK');assert.equal(r.status_preparo,'em_preparo');assert.deepEqual((await snapshot()).orders.filter(p=>p.company!==company),before);assert.equal(lastHTTP.filter(x=>x.action==='policy').length,0);assert(lastHTTP.some(x=>x.action==='guard_replies'));});
 }
 const q1=await quote('savore','SAVORE-01'),q2=await quote('viva-festas','VIVA-01'),other=await quote('viva-festas','OTHER-01',foreign),snap=await snapshot();
 await check('Quote reference requires matching company, customer and one valid header; no order/stock/counter changes',async()=>{
  for(const [company,ref,ok] of [['savore',q1.referencia,true],['viva-festas',q2.referencia,true],['savore',q2.referencia,false],['viva-festas',q1.referencia,false],['viva-festas',other.referencia,false]]){const r=await run(company,event('Orcamento NEXORA: '+ref));assert.equal(r.referencia_verificada,ok);assert(!lastOutputs.has('[DB HOMO] Guard'));}
  for(const text of ['Orcamento NEXORA: '+q1.referencia+'\nOrcamento NEXORA: '+q2.referencia,'Orcamento NEXORA: '+q1.referencia+'\nPedido NEXORA: CAT-FOREIGN-1234']){assert.equal((await run('savore',event(text))).referencia_verificada,false);}
  assert.deepEqual(await snapshot(),snap);
 });
 await check('Outgoing staff event uses trusted canonical instance, removes secrets/text/name, affects only selected company and customer',async()=>{
  const r=await run('viva-festas',event('PRIVACY_SENTINEL',{key:{fromMe:true},id:'STAFF-LAB-01',body:{company:'savore'}}));assert.equal(r.kind,'HUMAN_ATTENDANCE');assert.equal(r.orcamentos_atingidos,1);assert.equal(lastHTTP[0].instance,'vivafestas');assert(!JSON.stringify(lastHTTP).includes('PRIVACY_SENTINEL'));const rows=(await db.query('SELECT referencia,status FROM solicitacoes_orcamento ORDER BY referencia')).rows;assert.equal(rows.find(q=>q.referencia===q2.referencia).status,'em_atendimento');assert.equal(rows.find(q=>q.referencia===q1.referencia).status,'novo');assert.equal(rows.find(q=>q.referencia===other.referencia).status,'novo');
 });
 await check('Human policy stops same customer before Guard or any simulated reply, other company still BOT',async()=>{const r=await run('viva-festas',event());assert.equal(r.status,'NEXORA_HOMO_REAL_SILENCIO_COMERCIAL');assert.equal(r.guard_claimed,false);assert(!lastOutputs.has('[DB HOMO] Guard'));const otherCompany=await run('savore',event('Orcamento NEXORA: '+q1.referencia));assert.equal(otherCompany.referencia_verificada,true);});
 await check('Known bot MID is not interpreted as staff message',async()=>{
  await db.query("INSERT INTO nexora_commercial_outbox(empresa_id,quote_id,kind,dedupe_key,destination,body,status,provider_message_id) VALUES(101,$1,'QUOTE_ACK','lab-known-bot',$2,'ficticio','ACCEPTED','BOT-KNOWN-LAB')",[q1.id,cliente]);const r=await run('savore',event('PRIVACY_SENTINEL',{key:{fromMe:true},id:'BOT-KNOWN-LAB'}));assert.equal(r.kind,'AUTOMATED_MESSAGE');assert.equal((await db.query('SELECT status FROM solicitacoes_orcamento WHERE id=$1',[q1.id])).rows[0].status,'novo');
 });
 await check('Sends-enabled clone setting refuses both incoming and outgoing before API and Guard',async()=>{await db.query('INSERT INTO nexora_commercial_settings(empresa_id,sends_enabled) VALUES(101,true) ON CONFLICT(empresa_id) DO UPDATE SET sends_enabled=true');assert.equal((await db.query('SELECT sends_enabled FROM nexora_commercial_settings WHERE empresa_id=101')).rows[0].sends_enabled,true);for(const payload of [event(),event('x',{key:{fromMe:true}})]){assert.equal((await run('savore',payload)).status,'NEXORA_HOMO_REAL_PREFLIGHT_RECUSADO');assert.equal(lastHTTP.length,0);assert(!lastOutputs.has('[DB HOMO] Guard'));}await db.query('UPDATE nexora_commercial_settings SET sends_enabled=false');});

 for(const company of Object.keys(canonical))await check(company+': complete receiver resumes legacy HUMAN only after documented commercial expiry, preserving quote and business data',async()=>{
  const id=company==='savore'?101:202,session=cliente+'_'+canonical[company];
  await db.query("DELETE FROM n8n_guard_inbox WHERE business_id=$1",[String(id)]);
  await db.query("UPDATE solicitacoes_orcamento SET ultima_humana_em=now()-interval '121 minutes',silencio_ate=now()-interval '1 minute',status='em_atendimento' WHERE empresa_id=$1 AND telefone=$2",[id,cliente]);
  await db.query("UPDATE nexora_outgoing_observations SET occurred_at=now()-interval '121 minutes',quiet_until=now()-interval '1 minute' WHERE empresa_id=$1 AND destination=$2 AND status='HUMAN'",[id,cliente]);
  await db.query("UPDATE n8n_conversations SET mode='HUMAN',bot_enabled=false,state='HUMAN',human_since=now()-interval '4 hours',updated_at=now()-interval '4 hours',processing_owner=NULL,processing_message_id=NULL,processing_until=NULL WHERE business_id=$1 AND customer_phone=$2",[String(id),cliente]);
  await db.query("UPDATE memoria_comercial SET precisa_humano=true,lead_stage='aguardando_atendimento_humano',updated_at=now()-interval '4 hours' WHERE session_id=$1",[session]);
  const qBefore=(await db.query('SELECT * FROM solicitacoes_orcamento ORDER BY id')).rows,snapBefore=await snapshot();
  const foreignBefore=(await db.query('SELECT * FROM n8n_conversations WHERE business_id<>$1 ORDER BY business_id,customer_phone',[String(id)])).rows;
  const r=await run(company,event('NEXORAHOMO'));
  assert.equal(r.action,'PROCESS');assert.equal(r.mode,'BOT');assert.equal(r.envios_simulados,1);assert.equal(r.envios_reais,0);
  assert.equal((await db.query('SELECT mode FROM n8n_conversations WHERE business_id=$1 AND customer_phone=$2',[String(id),cliente])).rows[0].mode,'BOT');
  assert.equal((await db.query('SELECT precisa_humano FROM memoria_comercial WHERE session_id=$1',[session])).rows[0].precisa_humano,false);
  assert.deepEqual((await db.query('SELECT * FROM solicitacoes_orcamento ORDER BY id')).rows,qBefore);
  assert.deepEqual(await snapshot(),snapBefore);
  assert.deepEqual((await db.query('SELECT * FROM n8n_conversations WHERE business_id<>$1 ORDER BY business_id,customer_phone',[String(id)])).rows,foreignBefore);
  assert.equal((await db.query("SELECT count(*)::int n FROM n8n_conversation_events WHERE business_id=$1 AND event_name='COMMERCIAL_HUMAN_QUIET_EXPIRED'",[String(id)])).rows[0].n,1);
 });
 for(const company of Object.keys(canonical))await check(company+': staff reply during queued wait is rechecked before a simulated response and current queued item is released',async()=>{
  const id=company==='savore'?101:202,session=cliente+'_'+canonical[company],owner='preceding-worker-'+company;
  await db.query("INSERT INTO n8n_guard_inbox(business_id,message_id,customer_phone,session_id,status,owner) VALUES($1,$2,$3,$4,'PROCESSING',$5)",[String(id),'preceding-message-'+company,cliente,session,owner]);
  await db.query("UPDATE n8n_conversations SET processing_owner=$3,processing_message_id=$4,processing_until=now()+interval '5 minutes',updated_at=now() WHERE business_id=$1 AND customer_phone=$2",[String(id),cliente,owner,'preceding-message-'+company]);
  const before=await snapshot();let waited=0;
  const r=await run(company,event('NEXORAHOMO',{id:'WAIT-HUMAN-'+company}),{onWait:async()=>{
   assert.equal(++waited,1);await db.query("SELECT nexora_guard_finish($1,'DONE',false)",[owner]);
   const observed=await lib.observeCompanyMessage(db,{fromMe:true,group:false,instanceVerified:true,companyId:id,instance:canonical[company],customerPhone:cliente,messageId:'STAFF-DURING-WAIT-'+company,occurredAt:new Date()});
   assert.equal(observed.kind,'HUMAN_ATTENDANCE');
  }});
  assert.equal(waited,1);assert.equal(r.action,'IGNORE_HUMAN_MODE');assert.equal(r.envios_simulados,0);assert.equal(r.envios_reais,0);
  assert(lastOutputs.has('[DB HOMO] Reavaliar Guard'));assert(!lastOutputs.has('[SIMULADO] Menu'));assert.deepEqual(await snapshot(),before);
  const queued=(await db.query("SELECT status,owner FROM n8n_guard_inbox WHERE business_id=$1 AND message_id=$2",[String(id),'WAIT-HUMAN-'+company])).rows[0];assert.equal(queued.status,'IGNORED');assert.equal(queued.owner,null);
 });

 await check('SEND_MESSAGE API receipt is canonical, private and automatic; incoming/API groups are refused',async()=>{
  for(const company of Object.keys(canonical)){
   const id=company==='savore'?101:202,mid='KNOWN-API-'+company;
   await db.query("INSERT INTO nexora_automation_intents(empresa_id,destination,purpose,source_key,status,provider_message_id) VALUES($1,$2,'BOT_REPLY',$3,'ACCEPTED',$4)",[id,cliente,'known-api-'+company,mid]);
   const r=await run(company,event('PRIVACY_SENTINEL',{id:mid,key:{fromMe:true},body:{event:'SEND_MESSAGE',company:'evil'}}));assert.equal(r.kind,'AUTOMATED_MESSAGE');assert.equal(lastHTTP[0].event,'send.message');assert.equal(lastHTTP[0].instance,canonical[company]);assert(!JSON.stringify(lastHTTP).includes('evil'));
   for(const payload of [event('x',{body:{event:'SEND_MESSAGE'}}),event('x',{body:{event:'SEND_MESSAGE'},key:{fromMe:true,remoteJid:'123@g.us'}})]){await run(company,payload);assert.equal(lastHTTP.length,0);assert(!lastOutputs.has('[DB HOMO] Guard'));}
  }
 });
 console.log(JSON.stringify({status:'PASS_LOCAL_PGLITE_NOT_NATIVE',revision:'V3_3_SEND_MESSAGE',receiver_checks:checks.length,results:checks,real_http:0,real_whatsapp:0}));
}finally{await db.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
