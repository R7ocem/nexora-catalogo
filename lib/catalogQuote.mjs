import crypto from 'node:crypto';
import { prepareQuoteMessages } from './quoteAttendance.mjs';
export function orcamentoPublico(row, company, duplicate=false) {
  const itens=Array.isArray(row.itens)?row.itens:JSON.parse(row.itens||'[]');
  return {referencia:row.referencia,company,status:row.status,valor_minimo:row.valor_minimo==null?null:Number(row.valor_minimo),
    minimo_parcial:itens.some(i=>i.subtotal_minimo==null),itens,duplicate,pedido_confirmado:false,estoque_reservado:false};
}
// A transação e o lock da empresa pertencem ao chamador. Tudo é calculado com dados do banco.
export async function registrarOrcamentoSeNecessario(client, request, helpers) {
  const {empresa,items,customerPhone,clientOrderKey,customerName,observacao}=request;
  const previous=(await client.query('SELECT * FROM solicitacoes_orcamento WHERE empresa_id=$1 AND client_order_key=$2',[empresa.id,clientOrderKey])).rows[0];
  if(previous){if(helpers.telefonePedido(previous.telefone)!==customerPhone)throw Error('checkout_key_customer_mismatch');return orcamentoPublico(previous,empresa.slug,true);}
  if(!items.every(i=>i&&typeof i==='object'&&!Array.isArray(i)))throw Error('invalid_product');
  const ids=items.map(i=>Number(i.product_id||i.id));
  if(!ids.every(id=>Number.isSafeInteger(id)&&id>0))throw Error('invalid_product');
  const products=(await client.query(`SELECT * FROM catalogo_produtos WHERE empresa_id=$1 AND id=ANY($2::int[])
    AND ativo AND coalesce(is_available,true) ORDER BY id FOR UPDATE`,[empresa.id,[...new Set(ids)]])).rows;
  if(!products.some(p=>p.tipo_preco!=='fixo'))return null;
  const byId=new Map(products.map(p=>[p.id,p])),used=new Map(),itens=[];let minimoCentavos=0,hasKnownMinimum=false;
  for(const item of items){
    const p=byId.get(Number(item.product_id||item.id));if(!p)throw Error('product_unavailable');
    const q=helpers.quantidadePedido(item.quantity??item.quantidade);
    const selected=helpers.escolhasValidas(p,item.selected_options||item.variacoes_escolhidas||{});
    if(helpers.normalizarVariacoes(p.variacoes).some(g=>!selected[g.nome]))throw Error('missing_variation');
    const combinations=helpers.normalizarCombinacoes(p.variacoes),combination=combinations.length?helpers.combinacaoSelecionada(p,selected):null;
    if(combinations.length&&!combination)throw Error('variation_unavailable');
    if(combination&&p.track_stock===true&&combination.stock_quantity==null)throw Error('variation_stock_unavailable');
    const controlled=combination?.stock_quantity!=null||p.track_stock===true;
    const available=combination?.stock_quantity??Number(p.stock_quantity||0);
    const stockKey=String(p.id)+':'+(combination?.stock_quantity!=null?helpers.variantId(p.id,selected):'global');
    const required=(used.get(stockKey)||0)+q;used.set(stockKey,required);
    if(controlled&&required>available)throw Error('out_of_stock');
    const price=Number.isFinite(combination?.preco)&&combination.preco!==null?Number(combination.preco):Number(p.preco||0);
    if(!Number.isFinite(price)||price<0||(p.tipo_preco==='fixo'&&price<=0))throw Error('invalid_product_price');
    const cents=p.tipo_preco==='sob_consulta'&&price===0?null:Math.round(price*100);
    if(cents!==null&&(!Number.isSafeInteger(cents*q)||(p.tipo_preco==='fixo'&&cents<=0)))throw Error('invalid_product_price');
    const subtotal=cents===null?null:cents*q;
    if(subtotal!==null){minimoCentavos+=subtotal;hasKnownMinimum=true;}
    if(!Number.isSafeInteger(minimoCentavos)||minimoCentavos>99999999999999)throw Error('invalid_product_price');
    itens.push({product_id:p.id,nome_produto:p.nome,quantidade:q,tipo_preco:p.tipo_preco,
      sku:combination?.sku||'',variant_id:helpers.variantId(p.id,selected),variacoes_escolhidas:selected,
      preco_minimo_unitario:cents===null?null:cents/100,subtotal_minimo:subtotal===null?null:subtotal/100});
  }
  const reference='ORC-'+crypto.randomUUID();
  const row=(await client.query(`INSERT INTO solicitacoes_orcamento(empresa_id,session_id,cliente,telefone,itens,observacao,status,referencia,client_order_key,valor_minimo)
    VALUES($1,$2,$3,$4,$5::jsonb,$6,'novo',$7,$8,$9) RETURNING *`,[empresa.id,customerPhone+'_'+empresa.slug,
      String(customerName||'Cliente do catalogo').slice(0,200),customerPhone,JSON.stringify(itens),String(observacao||'').slice(0,4000),reference,clientOrderKey,hasKnownMinimum?minimoCentavos/100:null])).rows[0];
  await prepareQuoteMessages(client,empresa.id,reference);
  return orcamentoPublico(row,empresa.slug);
}
