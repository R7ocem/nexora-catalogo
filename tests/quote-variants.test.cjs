const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {PGlite}=require('@electric-sql/pglite');
(async()=>{const db=new PGlite(),checks=[];try{
 for(const f of ['001_setup.sql','011_inventory.sql','013_orders_panel.sql','016_n8n_multiempresa_base.sql','018_catalog_checkout.sql'])await db.exec(fs.readFileSync('sql/'+f,'utf8'));
 await db.exec('TRUNCATE catalogo_empresas CASCADE;');
 await db.exec(fs.readFileSync('sql/019_catalog_quote_checkout.sql','utf8').replaceAll('current_database()',"'nexora_savore_homologacao'"));
 await db.exec(fs.readFileSync('sql/020_quote_attendance_outbox.sql','utf8').replaceAll('current_database()',"'nexora_savore_homologacao'"));
 await db.exec(fs.readFileSync('sql/022_automated_message_origin.sql','utf8').replaceAll('current_database()',"'nexora_savore_homologacao'"));
 await db.exec("INSERT INTO catalogo_empresas(id,nome,slug,n8n_instance,n8n_next_order_number) VALUES(1,'Viva Festas','viva-festas','vivafestas',80),(2,'Savore','savore','savoregourmet',113);");
 await db.exec("UPDATE catalogo_empresas SET whatsapp='5511999991859',n8n_kitchen_whatsapp='5511999991859';");
 const options=[{nome:'Numero',valores:['9','8']},{nome:'Cor',valores:['Branco','Azul']},{nome:'Tamanho',valores:['32','40']},{tipo:'combinacoes',combinacoes:[
  {escolhas:{Numero:'9',Cor:'Branco',Tamanho:'32'},preco:20,stock_quantity:5,sku:'B9-BR-32'},
  {escolhas:{Numero:'8',Cor:'Branco',Tamanho:'32'},preco:18,stock_quantity:7,sku:'B8-BR-32'},
  {escolhas:{Numero:'9',Cor:'Azul',Tamanho:'40'},preco:30,stock_quantity:0,sku:'B9-AZ-40'},
  {escolhas:{Numero:'8',Cor:'Azul',Tamanho:'40'},preco:25,stock_quantity:2,sku:'B8-AZ-40'}]}];
 await db.query("INSERT INTO catalogo_produtos(id,empresa_id,codigo,nome,preco,track_stock,stock_quantity,variacoes) VALUES(1,1,'BALAO','Balao numerico',10,true,0,$1::jsonb),(2,1,'SERVICO','Decoracao a partir de',100,true,10,'[]'),(3,1,'CONSULTA','Projeto especial',0,false,0,'[]'),(4,2,'MENU','Menu sob consulta',50,false,0,'[]')",[JSON.stringify(options)]);
 await db.exec("UPDATE catalogo_produtos SET tipo_preco='a_partir_de' WHERE id IN(2,4);UPDATE catalogo_produtos SET tipo_preco='sob_consulta' WHERE id=3;");
 const homoRuntime=await import(require('node:url').pathToFileURL(require('node:path').resolve('lib/homologacaoRuntime.mjs')));
 const quoteLib=await import(pathToFileURL(path.resolve('lib/catalogQuote.mjs')));
 const orderValues=await import(pathToFileURL(path.resolve('lib/orderValues.mjs')));
 const wa=await import(pathToFileURL(path.resolve('lib/pedidoWhatsApp.mjs')));
 const src=fs.readFileSync('app/api/catalog/orders/route.js','utf8').replace(/^import .+;\r?\n/gm,'').replace(/export const /g,'const ').replace(/export async function /g,'async function ');
 const api=new Function('crypto','getPool','Response','registrarOrcamentoSeNecessario','clienteHomologacaoPermitido','canonicalDeliveryType','canonicalPaymentMethod',src+'\nreturn {POST};')(crypto,()=>({connect:async()=>({query:(q,p)=>db.query(q,p),release(){}})}),Response,quoteLib.registrarOrcamentoSeNecessario,homoRuntime.clienteHomologacaoPermitido,orderValues.canonicalDeliveryType,orderValues.canonicalPaymentMethod);
 const item=(id,quantity,selected_options={})=>({product_id:id,quantity,selected_options,price:0,total:0});
 const white9={Numero:'9',Cor:'Branco',Tamanho:'32'},white8={Numero:'8',Cor:'Branco',Tamanho:'32'};
 const req=(key,items,extra={})=>({company:'viva-festas',client_order_key:key,customer_phone:'11999992725',customer_name:'Cliente teste',delivery_type:'Retirada',payment:'Pix',items,...extra});
 const post=async(body)=>{const r=await api.POST({json:async()=>body});return{http:r.status,...await r.json()};};
 const snapshot=async()=> (await db.query(`SELECT jsonb_build_object('produtos',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM catalogo_produtos t),'pedidos',(SELECT count(*) FROM pedidos),'itens',(SELECT count(*) FROM pedido_itens),'movimentos',(SELECT count(*) FROM stock_movements),'numeros',(SELECT jsonb_agg(n8n_next_order_number ORDER BY id) FROM catalogo_empresas)) r`)).rows[0].r;
 const check=async(name,fn)=>{await fn();checks.push({caso:name,passou:true});};let mixed;
 await check('Saldo geral nao autoriza venda de combinacao controlada sem saldo proprio',async()=>{
  const incomplete=structuredClone(options);incomplete.at(-1).combinacoes[0].stock_quantity=null;
  await db.query('UPDATE catalogo_produtos SET stock_quantity=50,variacoes=$1::jsonb WHERE id=1',[JSON.stringify(incomplete)]);
  const before=await snapshot();
  for(const [key,items]of [['UNKNOWN-STOCK-FIXED',[item(1,3,white9)]],['UNKNOWN-STOCK-QUOTE',[item(1,3,white9),item(2,1)]]]){
   const r=await post(req(key,items));assert.equal(r.http,400);assert.equal(r.error,'variation_stock_unavailable');assert(!r.order&&!r.quote);assert.deepEqual(await snapshot(),before);
  }
  assert.equal((await db.query("SELECT count(*)::int n FROM solicitacoes_orcamento WHERE client_order_key LIKE 'UNKNOWN-STOCK-%'")).rows[0].n,0);
  await db.query('UPDATE catalogo_produtos SET stock_quantity=0,variacoes=$1::jsonb WHERE id=1',[JSON.stringify(options)]);
 });
 await check('Carrinho misto com minimo gera orcamento, sem pedido baixa ou numeracao',async()=>{const before=await snapshot();mixed=await post(req('MIX',[item(1,3,white9),item(2,1)]));assert.equal(mixed.http,201);assert.equal(mixed.kind,'quote');assert.equal(mixed.quote.valor_minimo,160);assert(!mixed.quote.pedido_confirmado&&!mixed.quote.estoque_reservado);assert(!mixed.order);assert.equal(mixed.quote.itens[0].sku,'B9-BR-32');assert.equal(mixed.quote.itens[0].preco_minimo_unitario,20);assert.deepEqual(await snapshot(),before);});
 await check('Repetir solicitacao retorna mesma referencia sem duplicar',async()=>{const n=(await db.query('SELECT count(*)::int n FROM solicitacoes_orcamento')).rows[0].n;const r=await post(req('MIX',[item(2,1)]));assert.equal(r.http,200);assert(r.quote.duplicate);assert.equal(r.quote.referencia,mixed.quote.referencia);assert.equal((await db.query('SELECT count(*)::int n FROM solicitacoes_orcamento')).rows[0].n,n);});
 await check('Chave do orcamento de outro cliente recusada',async()=>{const r=await post(req('MIX',[item(2,1)],{customer_phone:'11888881859'}));assert.equal(r.http,409);assert(!r.quote);});
 await check('Sob consulta sem minimo nao vira venda de valor zero',async()=>{const before=await snapshot();const r=await post(req('CONSULTA',[item(3,2)]));assert.equal(r.http,201);assert.equal(r.quote.valor_minimo,null);assert(r.quote.minimo_parcial);assert.deepEqual(await snapshot(),before);const m=wa.mensagemOrcamentoSolicitado({slug:'viva-festas'},r.quote);assert(m.includes('Valor a definir'));assert(!m.includes('Total confirmado'));assert(!m.includes('Pagamento:'));});
 await check('Minimo parcial e apresentado como parcial sem afirmar total final',async()=>{const r=await post(req('PARCIAL',[item(2,1),item(3,1)]));assert.equal(r.quote.valor_minimo,100);assert(r.quote.minimo_parcial);const m=wa.mensagemOrcamentoSolicitado({slug:'viva-festas'},r.quote);assert(m.includes('Minimo parcial informado: R$ 100,00'));assert(m.includes('confirmacao da equipe'));});
 await check('Minimo cadastrado e calculado no servidor ignorando preco do cliente',async()=>{const r=await post(req('MIN',[item(2,2)]));assert.equal(r.quote.valor_minimo,200);assert(!r.quote.minimo_parcial);assert.equal(r.quote.itens[0].preco_minimo_unitario,100);});
 await check('Mesmo telefone e chave em Savore geram orcamento separado',async()=>{const r=await post(req('MIX',[item(4,1)],{company:'savore'}));assert.equal(r.quote.company,'savore');assert.notEqual(r.quote.referencia,mixed.quote.referencia);assert.equal(r.quote.valor_minimo,50);});
 await check('Referencia de orcamento de outra empresa nao gera mensagem',async()=>{assert.throws(()=>wa.mensagemOrcamentoSolicitado({slug:'savore'},mixed.quote));});
 await check('Variacoes distintas do balao tem preco e saldo independentes',async()=>{const r=await post(req('FIXED',[item(1,3,white9),item(1,2,white8)]));assert.equal(r.http,200);assert.equal(r.order.total,96);assert.equal(r.order.itens.length,2);assert.notEqual(r.order.itens[0].variant_id,r.order.itens[1].variant_id);assert.deepEqual(r.order.itens.map(x=>[x.sku,x.quantidade,x.preco_unitario,x.subtotal]),[['B9-BR-32',3,20,60],['B8-BR-32',2,18,36]]);const p=(await db.query('SELECT variacoes FROM catalogo_produtos WHERE id=1')).rows[0];assert.deepEqual(p.variacoes.at(-1).combinacoes.map(c=>c.stock_quantity),[2,5,0,2]);});
 await check('Mesma variacao em duas linhas nao pode ultrapassar saldo agregado',async()=>{const before=await snapshot();const r=await post(req('OVER',[item(1,2,white9),item(1,1,white9)]));assert.equal(r.error,'out_of_stock');assert.deepEqual(await snapshot(),before);});
 await check('Orcamento misto tambem valida soma das quantidades por variacao sem reservar',async()=>{const before=await snapshot();const r=await post(req('QOVER',[item(1,2,white9),item(1,1,white9),item(2,1)]));assert.equal(r.error,'out_of_stock');assert.deepEqual(await snapshot(),before);});
 await check('Combinacao esgotada recusada mesmo com saldo em outra cor',async()=>{const before=await snapshot();const r=await post(req('ZERO',[item(1,1,{Numero:'9',Cor:'Azul',Tamanho:'40'})]));assert.equal(r.error,'out_of_stock');assert.deepEqual(await snapshot(),before);});
 await check('Combinacao inexistente nao usa preco ou estoque do produto base',async()=>{const before=await snapshot();const r=await post(req('UNKNOWN',[item(1,1,{Numero:'9',Cor:'Branco',Tamanho:'40'})]));assert.equal(r.error,'variation_unavailable');assert.deepEqual(await snapshot(),before);});
 await check('Opcoes obrigatorias ausentes recusadas',async()=>{const r=await post(req('MISSING',[item(1,1,{Numero:'9'})]));assert.equal(r.error,'missing_variation');});
 await check('Orcamento nao pode incluir produto de outra empresa',async()=>{const r=await post(req('CROSS',[item(2,1),item(4,1)]));assert.equal(r.error,'product_unavailable');assert(!r.quote);});
 await check('Mensagem de orcamento inclui variacao quantidade minimo e referencia propria',async()=>{const text=wa.mensagemOrcamentoSolicitado({slug:'viva-festas',nome:'Viva Festas'},mixed.quote);assert(text.includes('Orcamento NEXORA: ORC-'));assert(text.includes('3x Balao numerico'));for(const detail of ['Numero: 9','Cor: Branco','Tamanho: 32'])assert(text.includes(detail));assert(text.includes('Valor minimo informado: R$ 160,00'));assert(!text.includes('Pedido NEXORA:'));assert(!text.includes('Total confirmado'));});
 console.log(JSON.stringify({status:"PASS",checks:checks.length}));
}finally{await db.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
