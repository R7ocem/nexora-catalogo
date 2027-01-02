// Fixture exclusivo do PostgreSQL descartável do CI; não aceita outro host, usuário ou banco.
const fs=require('node:fs'),assert=require('node:assert/strict'),{Pool}=require('pg');
const bank='nexora_multiempresas_homologacao';
(async()=>{
 const u=new URL(process.env.DATABASE_URL||'http://invalid');
 if(u.hostname!=='nexora-test-db'||u.username!=='nexora_test'||u.pathname!=='/nexora_ci'||process.env.NEXORA_CI_ISOLATED!=='true')throw Error('CI_DATABASE_RECUSADO');
 if(process.argv[2]==='prepare'){
  const admin=new Pool({connectionString:u.href});try{await admin.query('CREATE DATABASE '+bank);}finally{await admin.end();}
  u.pathname='/'+bank;const pool=new Pool({connectionString:u.href});
  try{
   for(const f of ['001_setup.sql','011_inventory.sql','012_smart_inventory.sql','013_orders_panel.sql','016_n8n_multiempresa_base.sql','018_catalog_checkout.sql','019_catalog_quote_checkout.sql','020_quote_attendance_outbox.sql','022_automated_message_origin.sql'])await pool.query(fs.readFileSync('/fixtures/sql/'+f,'utf8'));
   // Guard real somente no fixture vazio e descartavel do CI.
   for(const f of ['receiver-memory.sql','guard-control.sql','guard-v12.sql'])await pool.query(fs.readFileSync('/fixtures/tests/fixtures/'+f,'utf8'));
   await pool.query(fs.readFileSync('/fixtures/sql/021_commercial_guard_timeout.sql','utf8'));
   await pool.query('TRUNCATE catalogo_empresas CASCADE;');
   await pool.query("INSERT INTO catalogo_empresas(id,nome,slug,n8n_instance,whatsapp,n8n_kitchen_whatsapp,n8n_pix_key,n8n_pix_holder) VALUES(1,'Savore CI','savore','savoregourmet','5511888881111','5511888881111','PIX-COMERCIAL-NAO-EXIBIR','TITULAR-COMERCIAL'),(2,'Viva CI','viva-festas','vivafestas','5511888882222','5511888882222','PIX-COMERCIAL-NAO-EXIBIR','TITULAR-COMERCIAL');INSERT INTO catalogo_produtos(id,empresa_id,codigo,nome,preco,tipo_preco) VALUES(1,1,'HOMO','Brownie CI',12,'fixo'),(2,2,'HOMO','Balao CI',20,'fixo'),(3,2,'ORC','Servico CI',100,'a_partir_de');");
   await pool.query('INSERT INTO nexora_commercial_settings(empresa_id,sends_enabled) VALUES(1,false),(2,false) ON CONFLICT DO NOTHING');
  }finally{await pool.end();}
  console.log('HOMO_CI_FIXTURE_PREPARADO');return;
 }
 const base='http://nexora-homo:3000',token='B'.repeat(64),checks=[];
 const check=async(name,fn)=>{await fn();checks.push(name);};
 const request=async(path,options)=>{const r=await fetch(base+path,{...options,signal:AbortSignal.timeout(10000)});return {status:r.status,body:await r.json()};};
 await check('Ambas empresas ocultam pagamento e usam destino de teste no contexto HTTP',async()=>{
  for(const slug of ['savore','viva-festas']){
   const r=await request('/api/n8n/catalog-context?slug='+slug,{headers:{authorization:'Bearer '+token}});
   assert.equal(r.status,200);assert.equal(r.body.business.slug,slug);
   const serialized=JSON.stringify(r.body);assert(!serialized.includes('PIX-COMERCIAL-NAO-EXIBIR'));assert(!serialized.includes('TITULAR-COMERCIAL'));assert(!serialized.includes('551188888'));
   assert(serialized.includes('5511999997272'));
  }
 });
 const order=phone=>request('/api/catalog/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({company:'savore',client_order_key:'HOMO-HTTP-'+phone,customer_phone:phone,customer_name:'Cliente CI',delivery_type:'retirada',payment:'pix',items:[{product_id:1,quantity:1}]})});
 await check('Checkout HTTP recusa telefone fora do cliente de teste',async()=>{const r=await order('5511888889999');assert.equal(r.status,400);assert.equal(r.body.error,'invalid_customer_phone');});
 await check('Checkout HTTP aceita o cliente permitido no novo banco',async()=>{const r=await order('5511999992725');assert.equal(r.status,200);assert.equal(r.body.order.company,'savore');});
 await check('Orçamento HTTP prepara avisos apenas para participantes de teste',async()=>{
  const r=await request('/api/catalog/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({company:'viva-festas',client_order_key:'HOMO-QUOTE',customer_phone:'5511999992725',customer_name:'Cliente CI',delivery_type:'retirada',items:[{product_id:3,quantity:1}]})});assert.equal(r.status,201);assert.equal(r.body.kind,'quote');
  u.pathname='/'+bank;const pool=new Pool({connectionString:u.href});try{const m=(await pool.query('SELECT kind,destination FROM nexora_commercial_outbox ORDER BY id')).rows;assert.equal(m.length,2);assert.equal(m.find(m=>m.kind==='QUOTE_STORE').destination,'5511999991859');assert.equal(m.find(m=>m.kind==='QUOTE_ACK').destination,'5511999992725');}finally{await pool.end();}
 });
 await check('Gateway HTTP central valida Guard real e executa somente simulacao explicita',async()=>{
  u.pathname='/'+bank;const pool=new Pool({connectionString:u.href});try{
   const phone='5511999992725',source='HOMO-GATEWAY-SOURCE',owner='HOMO-GATEWAY-OWNER';
   const p={business_id:'1',company:'savore',numero:phone,user_id:phone,session_id:phone+'_savoregourmet',raw_instance:'savoregourmet',evolution_instance:'savoregourmet',source_verified:true,is_direct_message:true,has_supported_message:true,fromMe:false,event_type:'messages.upsert',store_authorized:false,message_id:source,mensagem:'menu'};
   await pool.query('SELECT nexora_guard_enter($1::jsonb,$2)',[JSON.stringify(p),owner]);
   const r=await request('/api/n8n/commercial',{method:'POST',headers:{'Content-Type':'application/json','x-nexora-commercial-secret':'CI-COMMERCIAL-ONLY-FAKE-SECRET-000000000000000000000000'},body:JSON.stringify({action:'guard_replies',company:'savore',instance:'savoregourmet',owner,source_message_id:source,dry_run:true,reply_type:'menu',replies:[{reply_kind:'BOT_MENU',text:'Simulacao CI sem WhatsApp',part:0}]})});
   assert.equal(r.status,200);assert.equal(r.body.results[0].kind,'SIMULATED');assert.equal(r.body.results[0].real_sends,0);assert.equal(r.body.results[0].simulated_sends,1);assert.equal(r.body.results[0].destination,phone);assert.equal((await pool.query('SELECT count(*)::int n FROM nexora_automation_intents')).rows[0].n,0);
   await pool.query("SELECT nexora_guard_finish($1,'DONE',true)",[owner]);
  }finally{await pool.end();}
 });

 await check('Entrada comercial compilada persiste antes do ACK e seis workers concorrentes enviam uma simulacao',async()=>{
  u.pathname='/'+bank;const pool=new Pool({connectionString:u.href});try{
   const secret='CI-COMMERCIAL-ONLY-FAKE-SECRET-000000000000000000000000',mid='HOMO-DURABLE-RECEIVER',payload={event:'messages.upsert',instance:'savoregourmet',data:{key:{fromMe:false,id:mid,remoteJid:'5511999992725@s.whatsapp.net'},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:'Pedido NEXORA: CAT-CI-NOT-EXISTS'}}};
   const commercial=(body,token=secret)=>request('/api/n8n/commercial',{method:'POST',headers:{'content-type':'application/json','x-nexora-commercial-secret':token},body:JSON.stringify(body)});
   assert.equal((await commercial({action:'receive',payload,dry_run:true,defer:true},'INVALID')).status,401);
   const before=(await pool.query("SELECT jsonb_build_object('orders',(SELECT jsonb_agg(to_jsonb(t) ORDER BY pedido_id) FROM pedidos t),'items',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM pedido_itens t),'products',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM catalogo_produtos t)) v")).rows[0].v;
   const intake=await commercial({action:'receive',payload,dry_run:true,defer:true});assert.equal(intake.status,200);assert.equal(intake.body.kind,'READY');assert.equal(intake.body.real_sends,0);
   const queued=(await pool.query('SELECT status,owner FROM n8n_guard_inbox WHERE message_id=$1',[mid])).rows[0];assert.equal(queued.status,'PROCESSING');assert.equal(queued.owner,intake.body.work.owner);
   const results=await Promise.all(Array.from({length:6},()=>commercial({action:'process_incoming',work:intake.body.work,dry_run:true,destination:'5511888880000'})));
   assert(results.every(r=>r.status===200));assert.equal(results.filter(r=>r.body.kind==='PROCESSED').length,1);assert.equal(results.reduce((n,r)=>n+(r.body.simulated_sends||0),0),1);assert.equal(results.reduce((n,r)=>n+(r.body.real_sends||0),0),0);
   assert.equal((await commercial({action:'receive',payload,dry_run:true,defer:true})).body.kind,'IGNORE_DUPLICATE');
   assert.equal((await pool.query('SELECT status FROM n8n_guard_inbox WHERE message_id=$1',[mid])).rows[0].status,'DONE');assert.equal((await pool.query('SELECT count(*)::int n FROM nexora_automation_intents')).rows[0].n,0);
   assert.deepEqual((await pool.query("SELECT jsonb_build_object('orders',(SELECT jsonb_agg(to_jsonb(t) ORDER BY pedido_id) FROM pedidos t),'items',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM pedido_itens t),'products',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM catalogo_produtos t)) v")).rows[0].v,before);
  }finally{await pool.end();}
 });
 await check('Coleta dos personalizados no HTTP compilado: concorrencia, detalhes, duas empresas e zero WhatsApp',async()=>{
  u.pathname='/'+bank;const pool=new Pool({connectionString:u.href});try{
   const secret='CI-COMMERCIAL-ONLY-FAKE-SECRET-000000000000000000000000';
   const commercial=body=>request('/api/n8n/commercial',{method:'POST',headers:{'content-type':'application/json','x-nexora-commercial-secret':secret},body:JSON.stringify(body)});
   const snapshot=async()=>(await pool.query("SELECT jsonb_build_object('orders',(SELECT jsonb_agg(to_jsonb(t) ORDER BY pedido_id) FROM pedidos t),'items',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM pedido_itens t),'products',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM catalogo_produtos t)) v")).rows[0].v;
   const before=await snapshot();
   for(const [id,instance]of [[1,'savoregourmet'],[2,'vivafestas']]){
    const process=async(label,text,expected)=>{
     const mid='HOMO-INTAKE-'+id+'-'+label,payload={event:'messages.upsert',instance,data:{key:{fromMe:false,id:mid,remoteJid:'5511999992725@s.whatsapp.net'},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:text}}};
     const intake=await commercial({action:'receive',payload,dry_run:true,defer:true});assert.equal(intake.status,200);assert.equal(intake.body.kind,'READY');
     const results=await Promise.all(Array.from({length:6},()=>commercial({action:'process_incoming',work:intake.body.work,dry_run:true})));
     assert(results.every(r=>r.status===200));assert.equal(results.filter(r=>r.body.kind===expected).length,1);assert.equal(results.reduce((n,r)=>n+(r.body.simulated_sends||0),0),1);assert.equal(results.reduce((n,r)=>n+(r.body.real_sends||0),0),0);
     assert.equal((await commercial({action:'receive',payload,dry_run:true,defer:true})).body.kind,'IGNORE_DUPLICATE');
    };
    await process('ASK','orcamento de personalizados','QUOTE_INTAKE_STARTED');
    const question=(await pool.query('SELECT * FROM solicitacoes_orcamento WHERE empresa_id=$1 AND client_order_key=$2',[id,'whatsapp-intake:HOMO-INTAKE-'+id+'-ASK'])).rows[0];assert(question);assert.equal(question.valor_minimo,null);assert.deepEqual(question.itens,[]);
    const details='Preciso de '+id+'0 itens personalizados azuis para 20/02. Confirmar proposta com a equipe.';
    await process('DETAILS',details,'QUOTE_DETAILS_COLLECTED');
    const quote=(await pool.query('SELECT * FROM solicitacoes_orcamento WHERE id=$1 AND empresa_id=$2',[question.id,id])).rows[0];assert(quote.observacao.includes(details));assert.equal(quote.status,'novo');assert.equal(quote.valor_minimo,null);
    const outbox=(await pool.query('SELECT body,status FROM nexora_commercial_outbox WHERE empresa_id=$1 AND quote_id=$2',[id,quote.id])).rows;assert.equal(outbox.length,2);assert(outbox.every(x=>x.status==='QUEUED'));assert(outbox.some(x=>x.body.includes(details)));
    assert.equal((await pool.query('SELECT count(*)::int n FROM nexora_commercial_events WHERE empresa_id=$1 AND quote_id=$2 AND kind=$3',[id,quote.id,'QUOTE_DETAILS_COLLECTED'])).rows[0].n,1);
    // Brazilian phone canonicalization may preserve either alias, never another company.
    const memories=(await pool.query('SELECT precisa_humano,pedido_atual FROM memoria_comercial WHERE company=$1 AND lead_stage=$2',[id===1?'savore':'viva-festas','aguardando_atendimento_humano'])).rows;assert.equal(memories.length,1);assert.equal(memories[0].precisa_humano,true);assert.equal(memories[0].pedido_atual._quote_intake.reference,quote.referencia);
   }
   assert.deepEqual(await snapshot(),before);assert.equal((await pool.query('SELECT count(*)::int n FROM nexora_automation_intents')).rows[0].n,0);
   assert.equal((await pool.query('SELECT count(*)::int n FROM nexora_commercial_settings WHERE sends_enabled')).rows[0].n,0);
  }finally{await pool.end();}
 });
 console.log(JSON.stringify({status:'PASS',checks:checks.length,scope:'compiled staging image and isolated PostgreSQL; test recipients and no commercial payment data; no WhatsApp'}));
})().catch(e=>{console.error(e);process.exitCode=1;});
