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
   for(const f of ['001_setup.sql','011_inventory.sql','012_smart_inventory.sql','013_orders_panel.sql','016_n8n_multiempresa_base.sql','018_catalog_checkout.sql','019_catalog_quote_checkout.sql','020_quote_attendance_outbox.sql'])await pool.query(fs.readFileSync('/fixtures/sql/'+f,'utf8'));
   // Stubs de identidade do Guard somente no fixture vazio do CI. Não simulam processamento n8n.
   await pool.query("CREATE FUNCTION nexora_guard_enter(jsonb,text) RETURNS boolean LANGUAGE sql AS 'SELECT true';CREATE FUNCTION nexora_guard_handoff(jsonb,text) RETURNS boolean LANGUAGE sql AS 'SELECT true';CREATE FUNCTION nexora_guard_finish(text,text,boolean) RETURNS boolean LANGUAGE sql AS 'SELECT true';TRUNCATE catalogo_empresas CASCADE;");
   await pool.query("INSERT INTO catalogo_empresas(id,nome,slug,n8n_instance,whatsapp,n8n_kitchen_whatsapp,n8n_pix_key,n8n_pix_holder) VALUES(1,'Savore CI','savore','savoregourmet','5511888881111','5511888881111','PIX-COMERCIAL-NAO-EXIBIR','TITULAR-COMERCIAL'),(2,'Viva CI','viva-festas','vivafestas','5511888882222','5511888882222','PIX-COMERCIAL-NAO-EXIBIR','TITULAR-COMERCIAL');INSERT INTO catalogo_produtos(id,empresa_id,codigo,nome,preco,tipo_preco) VALUES(1,1,'HOMO','Brownie CI',12,'fixo'),(2,2,'HOMO','Balao CI',20,'fixo'),(3,2,'ORC','Servico CI',100,'a_partir_de');");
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
  const r=await request('/api/catalog/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({company:'viva-festas',client_order_key:'HOMO-QUOTE',customer_phone:'5511999992725',customer_name:'Cliente CI',delivery_type:'retirada',items:[{product_id:3,quantity:1}]})});assert.equal(r.status,200);assert.equal(r.body.kind,'quote');
  u.pathname='/'+bank;const pool=new Pool({connectionString:u.href});try{const m=(await pool.query('SELECT kind,destination FROM nexora_commercial_outbox ORDER BY id')).rows;assert.equal(m.length,2);assert.equal(m.find(m=>m.kind==='QUOTE_STORE').destination,'5511999991859');assert.equal(m.find(m=>m.kind==='QUOTE_ACK').destination,'5511999992725');}finally{await pool.end();}
 });
 console.log(JSON.stringify({status:'PASS',checks:checks.length,scope:'compiled staging image and isolated PostgreSQL; test recipients and no commercial payment data; no WhatsApp'}));
})().catch(e=>{console.error(e);process.exitCode=1;});
