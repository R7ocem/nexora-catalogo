const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {PGlite}=require('@electric-sql/pglite');
(async()=>{const db=new PGlite(),checks=[];try{
 for(const f of ['001_setup.sql','011_inventory.sql','013_orders_panel.sql','016_n8n_multiempresa_base.sql','018_catalog_checkout.sql'])await db.exec(fs.readFileSync('sql/'+f,'utf8'));
 for(const f of ['019_catalog_quote_checkout.sql','020_quote_attendance_outbox.sql','022_automated_message_origin.sql'])await db.exec(fs.readFileSync('sql/'+f,'utf8').replaceAll('current_database()',"'nexora_savore_homologacao'"));
 await db.exec('TRUNCATE catalogo_empresas CASCADE;');
 await db.exec("INSERT INTO catalogo_empresas(id,nome,slug,n8n_instance,n8n_kitchen_whatsapp,whatsapp) VALUES(1,'Viva','viva-festas','vivafestas','5511999991859','5511999991859');");
 const lib=await import(pathToFileURL(path.resolve('lib/quoteAttendance.mjs'))),dispatch=await import(pathToFileURL(path.resolve('lib/commercialDispatcher.mjs'))),hooks=await import(pathToFileURL(path.resolve('lib/commercialWebhook.mjs')));
 const start=new Date((await db.query('SELECT now() t')).rows[0].t),at=m=>new Date(start.getTime()+m*60000),env={EVOLUTION_API_URL:'http://evolution.test',EVOLUTION_API_KEY:'LOCAL-FAKE-KEY'},pool={query:(...args)=>db.query(...args),connect:async()=>({query:(...args)=>db.query(...args),release(){}})};
 const tx=async fn=>{await db.exec('BEGIN');try{const r=await fn();await db.exec('COMMIT');return r;}catch(e){await db.exec('ROLLBACK');throw e;}};
 let quote,calls=[],seq=0;
 const setup=async()=>{await db.exec('TRUNCATE nexora_outgoing_observations,nexora_automation_intents,nexora_commercial_outbox,nexora_commercial_events,solicitacoes_orcamento RESTART IDENTITY CASCADE;');
  quote=(await db.query("INSERT INTO solicitacoes_orcamento(empresa_id,referencia,telefone,cliente,itens,criado_em) VALUES(1,'ORC-DISPATCH','5562999912725','Cliente fake','[]',$1) RETURNING *",[start])).rows[0];
  await tx(()=>lib.prepareQuoteMessages(db,1,quote.referencia,start));await db.exec('UPDATE nexora_commercial_settings SET sends_enabled=true;');calls=[];
 };
 const response=(value,ok=true)=>({ok,json:async()=>value});
 const healthy=async(url,options)=>{calls.push({url,method:options.method||'GET',body:options.body?JSON.parse(options.body):null});if(!options.method)return response({instance:{state:'open'}});const body=JSON.parse(options.body);return response({key:{fromMe:true,id:'MID-'+(++seq),remoteJid:body.number+'@s.whatsapp.net'}});};
 const run=(fetchImpl=healthy,minute=0,other={})=>dispatch.runCommercialDispatcher(pool,1,{fetchImpl,env,now:()=>at(minute),...other});
 const rows=()=>db.query('SELECT * FROM nexora_commercial_outbox ORDER BY id').then(r=>r.rows);
 const check=async(name,fn)=>{await setup();await fn();checks.push(name);};
 await check('Chave de ativação desligada impede qualquer HTTP',async()=>{await db.exec('UPDATE nexora_commercial_settings SET sends_enabled=false;');assert.deepEqual(await run(),{enabled:false,accepted:0,review:0});assert.equal(calls.length,0);});
 await check('Ack e aviso usam empresa/instância/destinos do banco e registram MIDs',async()=>{const r=await run();assert.equal(r.accepted,2);assert.equal(calls.filter(c=>c.method==='POST').length,2);assert(calls.every(c=>c.url.includes('/vivafestas')));assert((await rows()).every(m=>m.status==='ACCEPTED'&&m.provider_message_id));assert(calls.find(c=>c.method==='POST').body.text.includes('não confirma uma compra'));});
 await check('Repetição do tick não repete envio já aceito',async()=>{await run();const before=calls.length;await run();assert.equal(calls.length,before);});
 await check('Timeout após POST deixa REVIEW e nunca reenvia automaticamente',async()=>{const flaky=async(url,o)=>{if(o.method&&JSON.parse(o.body).number===quote.telefone){calls.push({method:'POST',customer:true});throw Error('timeout');}return healthy(url,o);};await run(flaky);assert.equal((await rows())[0].status,'REVIEW');await run(flaky,1);assert.equal(calls.filter(c=>c.customer).length,1);});
 await check('Resposta com destinatário divergente não confirma entrega ou aceite',async()=>{await run(async(url,o)=>{if(o.method)return response({key:{fromMe:true,id:'BAD-'+(++seq),remoteJid:'5511888888888@s.whatsapp.net'}});return healthy(url,o);});assert((await rows()).every(m=>m.status==='REVIEW'));});
 await check('Instância desconectada não recebe POST de envio',async()=>{await run(async()=>response({instance:{state:'close'}}));assert((await rows()).every(m=>m.status==='REVIEW'));assert.equal(calls.length,0);});
 await check('Atendimento iniciado durante preflight cancela o envio antes do POST',async()=>{const f=async(url,o)=>{if(!o.method)await tx(()=>lib.observeCompanyMessage(db,{companyId:1,instance:'vivafestas',instanceVerified:true,fromMe:true,group:false,customerPhone:quote.telefone,messageId:'HUMAN-DURING-PREFLIGHT',occurredAt:at(1)},at(1)));return healthy(url,o);};const r=await run(f,1);assert.equal(r.cancelled,1);assert.equal(calls.filter(c=>c.method==='POST').length,0);});
 await check('Falha de persistência após HTTP impede nova tentativa no mesmo destinatário',async()=>{let fail=true;const failingPool={...pool,connect:async()=>({query:async(q,p)=>{if(fail&&q.startsWith('UPDATE nexora_commercial_outbox SET status=$3')){fail=false;throw Error('database connection lost');}return db.query(q,p);},release(){}})};
  await assert.rejects(()=>dispatch.runCommercialDispatcher(failingPool,1,{fetchImpl:healthy,env,now:()=>start}));assert.equal((await rows())[0].status,'SENDING');await run(healthy,3);assert.equal((await rows())[0].status,'REVIEW');assert.equal(calls.filter(c=>c.method==='POST'&&c.body.number===quote.telefone).length,1);
 });
 const secret='a'.repeat(64),auth=value=>({headers:new Headers({'x-nexora-commercial-secret':value})});
 await check('Callback do proprio bot chega durante POST e nao inicia atendimento humano',async()=>{
  const f=async(url,o)=>{if(o.method&&JSON.parse(o.body).number===quote.telefone){
   const event={companyId:1,instance:'vivafestas',instanceVerified:true,fromMe:true,group:false,customerPhone:quote.telefone,messageId:'EARLY-BOT',occurredAt:at(1)};
   assert.equal((await tx(()=>lib.observeCompanyMessage(db,event,at(1)))).kind,'REVIEW_OUTGOING_ORIGIN');
   assert.equal((await db.query('SELECT status FROM solicitacoes_orcamento WHERE id=$1',[quote.id])).rows[0].status,'novo');
   assert.equal((await lib.commercialBotPolicy(db,1,quote.telefone,at(1))).bot_enabled,false);
   calls.push({method:'POST',body:JSON.parse(o.body)});return response({key:{fromMe:true,id:'EARLY-BOT',remoteJid:quote.telefone+'@s.whatsapp.net'}});
  }return healthy(url,o);};
  const r=await run(f,1);assert.equal(r.accepted,2);const q=(await db.query('SELECT status,silencio_ate FROM solicitacoes_orcamento WHERE id=$1',[quote.id])).rows[0];assert.equal(q.status,'novo');assert.equal(q.silencio_ate,null);
  assert.equal((await db.query('SELECT status FROM nexora_outgoing_observations')).rows[0].status,'AUTOMATED');assert.equal((await lib.commercialBotPolicy(db,1,quote.telefone,at(2))).mode,'BOT');
 });
 await check('MID humano diferente durante POST e aplicado somente depois de resolver o MID do bot',async()=>{
  const f=async(url,o)=>{if(o.method&&JSON.parse(o.body).number===quote.telefone){
   for(const messageId of ['CONCURRENT-BOT','CONCURRENT-HUMAN'])await tx(()=>lib.observeCompanyMessage(db,{companyId:1,instance:'vivafestas',instanceVerified:true,fromMe:true,group:false,customerPhone:quote.telefone,messageId,occurredAt:at(1)},at(1)));
   calls.push({method:'POST',body:JSON.parse(o.body)});return response({key:{fromMe:true,id:'CONCURRENT-BOT',remoteJid:quote.telefone+'@s.whatsapp.net'}});
  }return healthy(url,o);};
  await run(f,1);const q=(await db.query('SELECT status,silencio_ate FROM solicitacoes_orcamento WHERE id=$1',[quote.id])).rows[0];assert.equal(q.status,'em_atendimento');assert.equal(new Date(q.silencio_ate).getTime(),at(121).getTime());assert.equal(calls.filter(x=>x.method==='POST').length,1);
  assert.deepEqual((await db.query('SELECT status FROM nexora_outgoing_observations ORDER BY message_id')).rows.map(x=>x.status),['AUTOMATED','HUMAN']);
 });
 await check('Callback e timeout sem ACK continuam incertos sem converter quote em atendimento',async()=>{
  const f=async(url,o)=>{if(o.method&&JSON.parse(o.body).number===quote.telefone){calls.push({method:'POST',body:JSON.parse(o.body)});await tx(()=>lib.observeCompanyMessage(db,{companyId:1,instance:'vivafestas',instanceVerified:true,fromMe:true,group:false,customerPhone:quote.telefone,messageId:'UNCERTAIN-CALLBACK',occurredAt:at(1)},at(1)));throw Error('timeout');}return healthy(url,o);};
  await run(f,1);await run(f,3);assert.equal((await db.query('SELECT status FROM solicitacoes_orcamento WHERE id=$1',[quote.id])).rows[0].status,'novo');assert.equal((await db.query('SELECT status FROM nexora_outgoing_observations')).rows[0].status,'PENDING');assert.equal((await lib.commercialBotPolicy(db,1,quote.telefone,at(1000))).bot_enabled,false);assert.equal(calls.filter(x=>x.method==='POST'&&x.body.number===quote.telefone).length,1);
 });
 await check('Autenticação exige segredo próprio, forte e comparação segura em bytes',async()=>{assert(hooks.commercialAuthorized(auth(secret),secret));assert(!hooks.commercialAuthorized(auth('N8N-READ-TOKEN'),secret));assert(!hooks.commercialAuthorized(auth('é'.repeat(64)),secret));assert(!hooks.commercialAuthorized(auth('short'),'short'));});
 const payload=extra=>({event:'messages.upsert',instance:'vivafestas',data:{key:{fromMe:true,id:'M1',remoteJid:'556299912725@s.whatsapp.net',...extra},messageTimestamp:Math.floor(start.getTime()/1000)}});
 await check('Adaptador aceita saída pessoal e ignora grupo mesmo com PN alternativo',async()=>{assert(hooks.companyOutgoingEvent(payload()));assert.equal(hooks.companyOutgoingEvent(payload({remoteJid:'123@g.us',remoteJidAlt:'556299912725@s.whatsapp.net'})),null);assert.equal(hooks.companyOutgoingEvent(payload({fromMe:false})),null);});
 await check('LID somente com PN alternativo associado no evento autenticado',async()=>{assert.equal(hooks.companyOutgoingEvent(payload({remoteJid:'123456@lid'})),null);assert.equal(hooks.companyOutgoingEvent(payload({remoteJid:'123456@lid',remoteJidAlt:'556299912725@s.whatsapp.net'})).customerPhone,'556299912725');});
 await check('Evento sem timestamp não inventa momento do atendimento',async()=>{const p=payload();delete p.data.messageTimestamp;assert.throws(()=>hooks.companyOutgoingEvent(p),/timestamp_required/);});
 console.log(JSON.stringify({status:'PASS',checks:checks.length,scope:'actual dispatcher SQL with injected fake HTTP; zero real messages'}));
}finally{await db.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
