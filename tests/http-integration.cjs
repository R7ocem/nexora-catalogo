// Executar somente no ambiente CI descartável, com PostgreSQL separado e servidor compilado.
const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{Pool}=require('pg');
const secret='CI-COMMERCIAL-ONLY-FAKE-SECRET-000000000000000000000000';
(async()=>{
 const raw=process.env.DATABASE_URL,u=new URL(raw||'http://invalid');
 if(u.hostname!=='nexora-test-db'||u.pathname!=='/nexora_ci'||u.username!=='nexora_test'||process.env.NEXORA_CI_ISOLATED!=='true')throw Error('CI_DATABASE_RECUSADO');
 const base=process.env.NEXORA_CI_APP_URL;
 if(base!=='http://nexora-candidate:3000')throw Error('CI_APP_RECUSADO');
 const pool=new Pool({connectionString:raw}),checks=[];
 try{
  assert.equal((await pool.query('SELECT current_database() db')).rows[0].db,'nexora_ci');
  for(const f of ['001_setup.sql','011_inventory.sql','012_smart_inventory.sql','013_orders_panel.sql','016_n8n_multiempresa_base.sql','018_catalog_checkout.sql'])await pool.query(fs.readFileSync('/fixtures/sql/'+f,'utf8'));
  // Os guards de produção permanecem intactos nos arquivos; o fixture é autorizado só após identidade CI exata acima.
  for(const f of ['019_catalog_quote_checkout.sql','020_quote_attendance_outbox.sql','022_automated_message_origin.sql'])await pool.query(fs.readFileSync('/fixtures/sql/'+f,'utf8').replaceAll('current_database()',"'nexora_savore_homologacao'"));
  for(const f of ['receiver-memory.sql','guard-control.sql','guard-v12.sql'])await pool.query(fs.readFileSync('/fixtures/tests/fixtures/'+f,'utf8'));
  await pool.query(fs.readFileSync('/fixtures/sql/002_admin_users.sql','utf8').split('INSERT INTO catalogo_usuarios')[0]);
  await pool.query('TRUNCATE catalogo_empresas CASCADE;');
  await pool.query("INSERT INTO catalogo_empresas(id,nome,slug,n8n_instance,n8n_next_order_number,whatsapp,n8n_kitchen_whatsapp) VALUES(1,'Savore TESTE','savore','savoregourmet',77,'5511999991859','5511999991859'),(2,'Viva TESTE','viva-festas','vivafestas',77,'5511999991859','5511999991859');INSERT INTO catalogo_produtos(id,empresa_id,codigo,nome,preco,track_stock,stock_quantity) VALUES(1,1,'IGUAL','Brownie teste',12,true,10),(2,2,'IGUAL','Balao teste',20,true,10),(3,1,'ULTIMO','Ultima unidade',8,true,1),(4,2,'MINIMO','Servico a partir de',100,false,0);UPDATE catalogo_produtos SET tipo_preco='a_partir_de' WHERE id=4;");
  const request=async(path,options)=>{const r=await fetch(base+path,{...options,signal:AbortSignal.timeout(10000)});return{status:r.status,body:await r.json()};};
  const post=body=>request('/api/catalog/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const body=(company,key,product,extra={})=>({company,client_order_key:key,customer_phone:'5511999992725',customer_name:'Cliente CI',delivery_type:'retirada',payment:'pix',items:[{product_id:product,quantity:1}],...extra});
  const check=async(name,fn)=>{await fn();checks.push(name);};let a,b,quote;
  await check('HTTP real: contexto separa empresas e recusa identificadores conflitantes',async()=>{
   for(const slug of ['savore','viva-festas']){const r=await request('/api/n8n/catalog-context?slug='+slug,{headers:{authorization:'Bearer LOCAL-CI-READ-TOKEN'}});assert.equal(r.status,200);assert.equal(r.body.business.slug,slug);assert.equal(r.body.products.length,2);assert(r.body.products.every(p=>slug==='savore'?p.name.includes('Brownie')||p.name.includes('Ultima'):p.name.includes('Balao')||p.name.includes('Servico')));}
   const r=await request('/api/n8n/catalog-context?slug=viva-festas&instance=savoregourmet',{headers:{authorization:'Bearer LOCAL-CI-READ-TOKEN'}});assert.equal(r.status,409);assert(!r.body.business);
  });
  await check('6 checkouts simultâneos da mesma chave criam um pedido e baixam uma unidade',async()=>{
   const r=await Promise.all(Array.from({length:6},()=>post(body('savore','MESMA-CHAVE',1))));assert(r.every(x=>x.status===200));assert.equal(new Set(r.map(x=>x.body.order.pedido_id)).size,1);assert.equal(r.filter(x=>!x.body.duplicate).length,1);a=r[0].body.order;
   assert.equal((await pool.query('SELECT stock_quantity FROM catalogo_produtos WHERE id=1')).rows[0].stock_quantity,9);assert.equal((await pool.query("SELECT count(*)::int n FROM pedidos WHERE company='savore'")).rows[0].n,1);
  });
  await check('Mesmo cliente, chave, código e número77 em Viva continuam separados de Savore',async()=>{
   const r=await post(body('viva-festas','MESMA-CHAVE',2));assert.equal(r.status,200);b=r.body.order;assert.notEqual(a.pedido_id,b.pedido_id);assert.equal(a.numero_sequencial,77);assert.equal(b.numero_sequencial,77);assert.equal(a.total,12);assert.equal(b.total,20);
  });
  await check('Chaves diferentes concorrendo pela última unidade não vendem estoque negativo',async()=>{
   const r=await Promise.all(Array.from({length:4},(_,i)=>post(body('savore','LAST-'+i,3))));assert.equal(r.filter(x=>x.status===200).length,1);assert.equal(r.filter(x=>x.status===400&&x.body.error==='out_of_stock').length,3);assert.equal((await pool.query('SELECT stock_quantity FROM catalogo_produtos WHERE id=3')).rows[0].stock_quantity,0);
  });
  await check('Lock de Savore não impede checkout de Viva em outra conexão PostgreSQL',async()=>{
   const held=await pool.connect();try{await held.query('BEGIN');await held.query('SELECT id FROM catalogo_empresas WHERE id=1 FOR UPDATE');const r=await post(body('viva-festas','INDEPENDENTE',2));assert.equal(r.status,200);assert.equal(r.body.order.company,'viva-festas');}finally{await held.query('ROLLBACK');held.release();}
  });
  await check('HTTP real: outro cliente não recebe dados da chave já usada',async()=>{const r=await post(body('savore','MESMA-CHAVE',1,{customer_phone:'5511888881859'}));assert.equal(r.status,409);assert(!r.body.order);});
  await check('Orçamento concorrente é único, prepara2avisos e preserva pedidos/estoque/numeração',async()=>{
   const snapshot=async()=>(await pool.query("SELECT jsonb_build_object('orders',(SELECT count(*) FROM pedidos),'stock',(SELECT jsonb_agg(stock_quantity ORDER BY id) FROM catalogo_produtos),'numbers',(SELECT jsonb_agg(n8n_next_order_number ORDER BY id) FROM catalogo_empresas)) v")).rows[0].v;
   const before=await snapshot(),r=await Promise.all(Array.from({length:4},()=>post(body('viva-festas','QUOTE-ONE',4))));assert.equal(new Set(r.map(x=>x.body.quote?.referencia)).size,1);assert(r.every(x=>x.body.kind==='quote'));quote=r[0].body.quote;assert.equal(quote.valor_minimo,100);assert.deepEqual(await snapshot(),before);assert.equal((await pool.query('SELECT count(*)::int n FROM solicitacoes_orcamento')).rows[0].n,1);assert.equal((await pool.query('SELECT count(*)::int n FROM nexora_commercial_outbox')).rows[0].n,2);
  });
  const commercial=data=>request('/api/n8n/commercial',{method:'POST',headers:{'Content-Type':'application/json','x-nexora-commercial-secret':secret},body:JSON.stringify(data)});
  await check('Webhook HTTP autenticado observa equipe sem9, pausa120min apenas na Viva',async()=>{
   const r=await commercial({event:'messages.upsert',instance:'vivafestas',data:{key:{fromMe:true,id:'HUMAN-CI-1',remoteJid:'551199992725@s.whatsapp.net'},messageTimestamp:Math.floor(Date.now()/1000)}});assert.equal(r.status,200);assert.equal(r.body.kind,'HUMAN_ATTENDANCE');
   const p=await commercial({action:'policy',instance:'vivafestas',customer_phone:'5511999992725'});assert.equal(p.body.mode,'HUMAN');assert.equal(p.body.bot_enabled,false);
   const other=await commercial({action:'policy',instance:'savoregourmet',customer_phone:'5511999992725'});assert.equal(other.body.mode,'BOT');
   const q=(await pool.query('SELECT status,silencio_ate,ultima_humana_em FROM solicitacoes_orcamento WHERE referencia=$1',[quote.referencia])).rows[0];assert.equal(q.status,'em_atendimento');assert.equal(new Date(q.silencio_ate)-new Date(q.ultima_humana_em),120*60000);assert((await pool.query('SELECT status FROM nexora_commercial_outbox')).rows.every(m=>m.status==='CANCELLED'));
  });
  await check('Scheduler HTTP não envia mensagens enquanto empresas estão desabilitadas',async()=>{const r=await commercial({action:'tick'});assert.equal(r.status,200);assert.deepEqual(r.body.results,[]);assert.equal((await pool.query('SELECT count(*)::int n FROM nexora_commercial_outbox WHERE provider_message_id IS NOT NULL')).rows[0].n,0);});
  await check('HTTP de resposta exige dono PROCESSING do Guard e nao aceita destino do chamador',async()=>{
   const input={action:'guard_reply',instance:'savoregourmet',company:'savore',owner:'CI-OWNER',source_message_id:'CI-REPLY-SOURCE',reply_kind:'BOT_MENU',text:'Teste sem envio'};
   assert.equal((await commercial(input)).status,400);
   const p={business_id:'1',company:'savore',numero:'5511999992725',user_id:'5511999992725',session_id:'5511999992725_savoregourmet',raw_instance:'savoregourmet',evolution_instance:'savoregourmet',source_verified:true,is_direct_message:true,has_supported_message:true,fromMe:false,event_type:'messages.upsert',store_authorized:false,message_id:input.source_message_id,mensagem:'menu'};
   await pool.query('SELECT nexora_guard_enter($1::jsonb,$2)',[JSON.stringify(p),input.owner]);
   assert.equal((await commercial({...input,company:'viva-festas'})).status,400);
   const result=await commercial({...input,destination:'5511888880000'});assert.equal(result.status,409);assert.equal(result.body.kind,'SENDS_DISABLED');assert.equal(result.body.destination,p.numero);assert.equal((await pool.query('SELECT count(*)::int n FROM nexora_automation_intents')).rows[0].n,0);
  });
  await check('HTTP compilado recusa saldo geral como saldo de SKU ausente, em compra e orcamento misto',async()=>{
   const variants=[{nome:'Cor',valores:['Branco']},{nome:'Tamanho',valores:['09']},{tipo:'combinacoes',combinacoes:[{escolhas:{Cor:'Branco',Tamanho:'09'},preco:20,stock_quantity:null,sku:'CI-WHITE-09'}]}];
   await pool.query('UPDATE catalogo_produtos SET stock_quantity=50,variacoes=$1::jsonb WHERE id=2',[JSON.stringify(variants)]);
   const snapshot=async()=>(await pool.query("SELECT jsonb_build_object('products',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM catalogo_produtos p),'orders',(SELECT count(*) FROM pedidos),'items',(SELECT count(*) FROM pedido_itens),'stock_movements',(SELECT count(*) FROM stock_movements),'quotes',(SELECT count(*) FROM solicitacoes_orcamento),'outbox',(SELECT count(*) FROM nexora_commercial_outbox),'numbers',(SELECT jsonb_agg(n8n_next_order_number ORDER BY id) FROM catalogo_empresas)) v")).rows[0].v;
   const before=await snapshot(),item={product_id:2,quantity:3,selected_options:{Cor:'Branco',Tamanho:'09'}};
   for(const [key,items]of [['MISSING-SKU-FIXED',[item]],['MISSING-SKU-QUOTE',[item,{product_id:4,quantity:1}]]]){
    const r=await post(body('viva-festas',key,2,{items}));assert.equal(r.status,400);assert.equal(r.body.error,'variation_stock_unavailable');assert(!r.body.order&&!r.body.quote);assert.deepEqual(await snapshot(),before);
   }
  });
  await check('Painel HTTP compilado exige sessao e origem, isola empresas e serializa cliques repetidos',async()=>{
   await pool.query("INSERT INTO catalogo_usuarios(id,empresa_id,nome,email,senha_hash,papel) VALUES(11,1,'Savore CI','savore@invalid.test','NOT-A-PASSWORD','empresa_admin'),(22,2,'Viva CI','viva@invalid.test','NOT-A-PASSWORD','empresa_admin')");
   const cookie=id=>{const value=Buffer.from(JSON.stringify({id,exp:Math.floor(Date.now()/1000)+600})).toString('base64url');return 'nexora_catalogo_session='+value+'.'+crypto.createHmac('sha256','LOCAL-CI-FAKE-SECRET-NO-PRODUCTION-ACCESS').update(value).digest('base64url');};
   const action=(empresa,pedido,acao,id,origin=base)=>fetch(base+'/admin/orders/status',{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded',origin,...(id?{cookie:cookie(id)}:{})},body:new URLSearchParams({empresa_id:String(empresa),pedido_id:pedido,acao,filtro:'novo'})});
   const current=async id=>(await pool.query('SELECT status,status_preparo,atualizado_em,total FROM pedidos WHERE pedido_id=$1',[id])).rows[0];
   const initial=await current(a.pedido_id),foreign=await current(b.pedido_id);
   assert.equal((await action(1,a.pedido_id,'aceitar')).status,401);
   assert.equal((await action(1,a.pedido_id,'aceitar',11,'https://untrusted.invalid')).status,403);
   assert.equal((await action(2,b.pedido_id,'aceitar',11)).status,303);
   assert.deepEqual(await current(a.pedido_id),initial);assert.deepEqual(await current(b.pedido_id),foreign);
   const results=await Promise.all(Array.from({length:6},()=>action(1,a.pedido_id,'aceitar',11)));
   assert(results.every(r=>r.status===303));assert(results.some(r=>r.headers.get('location').includes('aviso_pedido=sem_aviso')));
   const accepted=await current(a.pedido_id);assert.equal(accepted.status_preparo,'em_preparo');assert.equal(Number(accepted.total),12);
   await action(1,a.pedido_id,'aceitar',11);assert.deepEqual(await current(a.pedido_id),accepted);
   await pool.query('UPDATE catalogo_usuarios SET ativo=false WHERE id=11');assert.equal((await action(1,a.pedido_id,'pronto',11)).status,401);assert.deepEqual(await current(a.pedido_id),accepted);
   await pool.query('UPDATE catalogo_usuarios SET ativo=true WHERE id=11');
   await action(1,a.pedido_id,'pronto',11);assert.equal((await current(a.pedido_id)).status_preparo,'pronto');
   await action(1,a.pedido_id,'saiu',11);assert.equal((await current(a.pedido_id)).status_preparo,'pronto');
   await action(1,a.pedido_id,'finalizar',11);assert.equal((await current(a.pedido_id)).status,'finalizado');
   await action(2,b.pedido_id,'aceitar',22);assert.equal((await current(b.pedido_id)).status_preparo,'em_preparo');
   assert.equal((await pool.query('SELECT count(*)::int n FROM nexora_automation_intents')).rows[0].n,0);
  });
  await check('Payloads do navegador gravam enums canonicos e recusam opcoes invalidas sem efeitos',async()=>{
   for(const [i,delivery,payment,expectedDelivery,expectedPayment]of [[1,'Retirada','Pix','retirada','pix'],[2,' Entrega ','Cartão','entrega','cartao'],[3,'RETIRADA',' DINHEIRO ','retirada','dinheiro']]){
    const r=await post(body('savore','BROWSER-LABELS-'+i,1,{delivery_type:delivery,payment}));assert.equal(r.status,200);assert.equal(r.body.order.entrega_retirada,expectedDelivery);assert.equal(r.body.order.pagamento,expectedPayment);
    const saved=(await pool.query('SELECT entrega_retirada,pagamento FROM pedidos WHERE pedido_id=$1',[r.body.order.pedido_id])).rows[0];assert.deepEqual(saved,{entrega_retirada:expectedDelivery,pagamento:expectedPayment});
   }
   const snapshot=async()=>(await pool.query("SELECT jsonb_build_object('orders',(SELECT count(*) FROM pedidos),'stock',(SELECT stock_quantity FROM catalogo_produtos WHERE id=1),'counter',(SELECT n8n_next_order_number FROM catalogo_empresas WHERE id=1)) v")).rows[0].v;
   const before=await snapshot();for(const [key,extra,error]of [['BAD-DELIVERY',{delivery_type:'teletransporte'},'invalid_delivery_type'],['BAD-PAYMENT',{payment:'cheque'},'invalid_payment_method']]){const r=await post(body('savore',key,1,extra));assert.equal(r.status,400);assert.equal(r.body.error,error);assert.deepEqual(await snapshot(),before);}
   // Read an old browser-created record without rewriting it or allocating another order number.
   await pool.query("UPDATE pedidos SET entrega_retirada='Entrega',pagamento='Cartão' WHERE pedido_id=$1",[a.pedido_id]);const old=await post(body('savore','MESMA-CHAVE',1));assert.equal(old.body.duplicate,true);assert.equal(old.body.order.entrega_retirada,'entrega');assert.equal(old.body.order.pagamento,'cartao');assert.deepEqual(await snapshot(),before);
  });
  await check('Metadados HTTP do link refletem a combinacao e nao expõem produto de outra empresa',async()=>{
   const variations=[{nome:'Embalagem',valores:['25','50']},{nome:'Cor',valores:['Branco','Azul']},{tipo:'combinacoes',combinacoes:[{escolhas:{Embalagem:'50',Cor:'Azul'},preco:25,stock_quantity:2,imagem_url:'https://images.invalid/azul.png',titulo:'Pacote50 azul CI'}]}];
   await pool.query("INSERT INTO catalogo_produtos(id,empresa_id,codigo,nome,preco,track_stock,stock_quantity,variacoes) VALUES(5,2,'LINK-CI','Produto selecionavel CI',10,true,5,$1::jsonb)",[JSON.stringify(variations)]);
   const query='?produto=5&quantidade=2&opcao.Embalagem=50&opcao.Cor=Azul&preco=0.01';
   const own=await fetch(base+'/viva-festas'+query);assert.equal(own.status,200);const html=await own.text();assert(html.includes('Pacote50 azul CI'));assert(html.includes('https://images.invalid/azul.png'));assert(html.includes('Preço por item: R$ 25,00'));assert(html.includes('Quantidade de compra: 2'));
   const foreign=await fetch(base+'/savore'+query);assert.equal(foreign.status,200);const other=await foreign.text();assert(!other.includes('Pacote50 azul CI'));assert(!other.includes('https://images.invalid/azul.png'));
  });
  console.log(JSON.stringify({status:'PASS',checks:checks.length,scope:'compiled HTTP server and real isolated PostgreSQL; concurrent checkouts and tenant isolation; no WhatsApp'}));
 }finally{await pool.end();}
})().catch(e=>{console.error(e);process.exitCode=1;});
