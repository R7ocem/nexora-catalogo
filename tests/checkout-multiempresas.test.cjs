const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{pathToFileURL}=require('node:url'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
(async()=>{const db=new PGlite(),checks=[];try{
 for(const f of ['001_setup.sql','011_inventory.sql','013_orders_panel.sql','016_n8n_multiempresa_base.sql','018_catalog_checkout.sql'])await db.exec(fs.readFileSync('sql/'+f,'utf8'));
 await db.exec('TRUNCATE catalogo_empresas CASCADE;');
 await db.exec(fs.readFileSync('sql/019_catalog_quote_checkout.sql','utf8').replaceAll('current_database()',"'nexora_savore_homologacao'"));
 await db.exec("INSERT INTO catalogo_empresas(id,nome,slug,n8n_instance,n8n_next_order_number) VALUES(1,'Savore','savore','savoregourmet',77),(2,'Viva Festas','viva-festas','vivafestas',77),(3,'Nova Empresa','nova-empresa','novaloja',1);");
 await db.exec("INSERT INTO catalogo_produtos(id,empresa_id,codigo,nome,preco,track_stock,stock_quantity) VALUES(1,1,'MESMO-CODIGO','Brownie',12,true,10),(2,2,'MESMO-CODIGO','Decoracao',200,true,10),(3,3,'NOVO','Produto novo',30,true,10);");
 const beforeSql=`SELECT jsonb_build_object('pedidos',(SELECT count(*)::int FROM pedidos),'itens',(SELECT count(*)::int FROM pedido_itens),'movimentos',(SELECT count(*)::int FROM stock_movements),'produtos',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM catalogo_produtos p),'empresas',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM catalogo_empresas e)) r`;
 const snapshot=async()=>(await db.query(beforeSql)).rows[0].r;
 const code=fs.readFileSync('app/api/catalog/orders/route.js','utf8').replace(/^import .+;\r?\n/gm,'').replace(/export const /g,'const ').replace(/export async function /g,'async function ');
 const pool={connect:async()=>({query:(q,a)=>db.query(q,a),release(){}})};
 const homoRuntime=await import(require('node:url').pathToFileURL(require('node:path').resolve('lib/homologacaoRuntime.mjs')));
 const quotes=await import(pathToFileURL(path.resolve('lib/catalogQuote.mjs')));
 const orderValues=await import(pathToFileURL(path.resolve('lib/orderValues.mjs')));
 const api=new Function('crypto','getPool','Response','registrarOrcamentoSeNecessario','clienteHomologacaoPermitido','canonicalDeliveryType','canonicalPaymentMethod',code+'\nreturn {POST,GET};')(crypto,()=>pool,Response,quotes.registrarOrcamentoSeNecessario,homoRuntime.clienteHomologacaoPermitido,orderValues.canonicalDeliveryType,orderValues.canonicalPaymentMethod);
 const helper=await import(pathToFileURL(path.resolve('lib/pedidoWhatsApp.mjs')));
 const body=(company,key,product,extra={})=>({company,client_order_key:key,customer_phone:'11999992725',customer_name:'Cliente ficticio',delivery_type:'Retirada',payment:'Pix',items:[{product_id:product,quantity:2,price:0,total:0}],...extra});
 const post=async data=>{const r=await api.POST({json:async()=>data});return{http:r.status,...await r.json()};};
 const check=async(name,fn)=>{await fn();checks.push({caso:name,passou:true});};
 const orders=[];
 await check('Mesmo cliente chave codigo e numero de pedido ficam separados entre Savore e Viva',async()=>{
  for(const [company,product,total]of [['savore',1,24],['viva-festas',2,400]]){const r=await post(body(company,'MESMA-CHAVE',product));assert.equal(r.http,200);assert.equal(r.order.company,company);assert.equal(r.order.numero_sequencial,77);assert.equal(r.order.total,total);orders.push(r.order);}
  assert.notEqual(orders[0].pedido_id,orders[1].pedido_id);assert.equal((await db.query('SELECT count(*)::int n FROM pedidos')).rows[0].n,2);
  assert.deepEqual((await db.query('SELECT stock_quantity FROM catalogo_produtos WHERE id IN(1,2) ORDER BY id')).rows.map(x=>x.stock_quantity),[8,8]);
 });
 await check('Telefone e sessao persistidos com empresa correta nas duas lojas',async()=>{
  for(const o of orders){const p=(await db.query('SELECT telefone,session_id FROM pedidos WHERE pedido_id=$1',[o.pedido_id])).rows[0];assert.equal(p.telefone,'5511999992725');assert.equal(p.session_id,'5511999992725_'+o.company);}
 });
 for(const [company,product]of [['savore',1],['viva-festas',2]]){
  await check(company+': repeticao mesma chave nao cria pedido nem baixa estoque',async()=>{const before=await snapshot();const r=await post(body(company,'MESMA-CHAVE',product));assert.equal(r.http,200);assert(r.duplicate);assert.equal(r.order.pedido_id,orders.find(o=>o.company===company).pedido_id);assert.deepEqual(await snapshot(),before);});
  await check(company+': outro cliente com chave existente nao recebe pedido',async()=>{const before=await snapshot();const r=await post(body(company,'MESMA-CHAVE',product,{customer_phone:'11888881859'}));assert.equal(r.http,409);assert(!r.order);assert.deepEqual(await snapshot(),before);});
  await check(company+': produto da outra empresa recusado',async()=>{const before=await snapshot();const r=await post(body(company,'CRUZADO',product===1?2:1));assert.equal(r.http,400);assert.equal(r.error,'product_unavailable');assert.deepEqual(await snapshot(),before);});
  await check(company+': quantidade zero negativa fracionaria e nao numerica recusadas',async()=>{
   for(const quantity of [0,-1,1.5,'abc',true,null,2147483648]){const before=await snapshot();const r=await post(body(company,'Q-'+String(quantity),product,{items:[{product_id:product,quantity}]}));assert.equal(r.http,400);assert.equal(r.error,'invalid_quantity');assert.deepEqual(await snapshot(),before);}
  });
  await check(company+': telefone invalido recusado sem efeitos',async()=>{const before=await snapshot();const r=await post(body(company,'PHONE',product,{customer_phone:'123'}));assert.equal(r.http,400);assert.equal(r.error,'invalid_customer_phone');assert.deepEqual(await snapshot(),before);});
  await check(company+': falta de estoque nao avanca numeracao nem altera dados',async()=>{const before=await snapshot();const r=await post(body(company,'SALDO',product,{items:[{product_id:product,quantity:99}]}));assert.equal(r.http,400);assert.equal(r.error,'out_of_stock');assert.deepEqual(await snapshot(),before);});
  await check(company+': mensagem usa referencia e valor do servidor',async()=>{const order=orders.find(o=>o.company===company);const link=new URL(helper.urlPedidoConfirmado('5511999007272',{slug:company,nome:company},order));const text=link.searchParams.get('text');assert(text.includes('Pedido NEXORA: '+order.pedido_id));assert(text.includes(order.itens[0].nome_produto));assert(text.includes(company==='savore'?'R$ 24,00':'R$ 400,00'));assert(text.includes('\n'));assert(!text.includes('\\n'));});
 }
 await check('Consulta publica pelo ID nao devolve pedido da outra empresa',async()=>{for(const o of orders){const company=o.company==='savore'?'viva-festas':'savore';const r=await api.GET(new Request('https://example/api?company='+company+'&ids='+o.pedido_id));assert.deepEqual((await r.json()).orders,[]);}});
 await check('Identificadores de empresa contraditorios recusados',async()=>{const before=await snapshot();const r=await post(body('savore','MISMATCH',1,{slug:'viva-festas'}));assert.equal(r.http,400);assert.equal(r.error,'business_identifier_mismatch');assert.deepEqual(await snapshot(),before);});
 await check('Empresa nova usa numeracao configurada a partir de1',async()=>{const r=await post(body('nova-empresa','INICIAL',3));assert.equal(r.http,200);assert.equal(r.order.numero_sequencial,1);assert.equal(r.order.company,'nova-empresa');assert.equal((await db.query('SELECT n8n_next_order_number FROM catalogo_empresas WHERE id=3')).rows[0].n8n_next_order_number,2);});
 await check('Empresa bloqueada nao aceita compra',async()=>{await db.exec('UPDATE catalogo_empresas SET bloqueado=true WHERE id=2');const before=await snapshot();const r=await post(body('viva-festas','BLOQUEADA',2));assert.equal(r.http,404);assert.deepEqual(await snapshot(),before);});
 const secret='ERRO_DE_BANCO_COM_SEGREDO';const failApi=new Function('crypto','getPool','Response',code+'\nreturn {POST};')(crypto,()=>({connect:async()=>({query:async q=>{if(q==='BEGIN'||q==='ROLLBACK')return{rows:[]};throw Error(secret);},release(){}})}),Response);
 const failure=await failApi.POST({json:async()=>body('savore','ERRO',1)});const failureBody=await failure.json();assert.equal(failure.status,500);assert(!JSON.stringify(failureBody).includes(secret));checks.push({caso:'Erro inesperado nao exposto ao cliente',passou:true});
 console.log(JSON.stringify({status:"PASS",checks:checks.length,scope:"multi-tenant checkout API + SQL"}));
}finally{await db.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
