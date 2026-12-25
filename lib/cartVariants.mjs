const available=(c,stock,tracked)=>c.stock_quantity!=null?c.stock_quantity>0:!tracked;
// Unknown SKU stock can be selected to inspect its price, but cannot authorize a purchase.
const selectable=(c,stock,tracked)=>c.stock_quantity==null||available(c,stock,tracked);
export function opcaoTemEstoque(combinations,group,value,stock=0,tracked=false) {
  return !combinations.length||combinations.some(c=>c.escolhas[group]===value&&available(c,stock,tracked));
}
export function opcaoSelecionavel(combinations,group,value,stock=0,tracked=false) {
  return !combinations.length||combinations.some(c=>c.escolhas[group]===value&&selectable(c,stock,tracked));
}
export function selecionarVariacao(combinations,current,group,value,stock=0,tracked=false) {
  if(!combinations.length)return{...current,[group]:value};
  const candidates=combinations.filter(c=>c.escolhas[group]===value&&selectable(c,stock,tracked));
  if(!candidates.length)return current;
  const score=c=>Object.entries(current).filter(([key,v])=>key!==group&&c.escolhas[key]===v).length;
  const best=candidates.reduce((a,b)=>score(b)>score(a)?b:a);
  return {...Object.fromEntries(Object.entries(current).filter(([key,v])=>key!==group&&best.escolhas[key]===v)),[group]:value};
}
