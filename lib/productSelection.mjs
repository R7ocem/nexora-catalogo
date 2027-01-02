const forbidden=new Set(['__proto__','prototype','constructor']);
const json=v=>{if(Array.isArray(v))return v;try{const x=JSON.parse(v||'[]');return Array.isArray(x)?x:[];}catch{return [];}};
const text=v=>typeof v==='string'?v.trim():'';
export function selectionGroups(product){
 return json(product?.variacoes).filter(x=>x?.tipo!=='combinacoes').map(x=>({name:text(x?.nome),values:Array.isArray(x?.valores)?x.valores.map(v=>String(v).trim()).filter(Boolean):[]})).filter(x=>x.name&&!forbidden.has(x.name)&&x.values.length);
}
const combinations=p=>json(p?.variacoes).filter(x=>x?.tipo==='combinacoes'&&Array.isArray(x.combinacoes)).flatMap(x=>x.combinacoes);
function validatedChoices(product,choices){
 if(!choices||typeof choices!=='object'||Array.isArray(choices))return null;
 const groups=selectionGroups(product),map=new Map(groups.map(x=>[x.name,x.values])),result={};
 for(const [key,value]of Object.entries(choices)){
  if(forbidden.has(key)||!map.has(key)||typeof value!=='string'||!map.get(key).includes(value))return null;
  result[key]=value;
 }
 const complete=groups.every(g=>Object.hasOwn(result,g.name));
 const rows=combinations(product);
 if(complete&&rows.length&&!rows.some(c=>Object.keys(c?.escolhas||{}).length===groups.length&&groups.every(g=>c.escolhas[g.name]===result[g.name])))return null;
 return {choices:result,complete};
}
export function safeProductImage(value){
 const s=text(value);if(!s)return '';
 if(s.startsWith('/')&&!s.startsWith('//')&&!s.includes('\\'))return s;
 try{const u=new URL(s);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password?u.href:'';}catch{return '';}
}
export function productPresentation(product,choices={}){
 const selection=validatedChoices(product,choices);if(!selection)return null;
 const rows=combinations(product),combo=selection.complete?rows.find(c=>selectionGroups(product).every(g=>c?.escolhas?.[g.name]===selection.choices[g.name])):null;
 const selected=Object.entries(selection.choices).map(([k,v])=>`${k}: ${v}`).join(', ');
 const amount=combo?.preco==null?Number(product.preco):Number(combo.preco);
 return {name:text(combo?.titulo)||[product.nome,selected].filter(Boolean).join(' — '),image:safeProductImage(combo?.imagem_url)||safeProductImage(product.imagem_url),price:Number.isFinite(amount)?amount:null,complete:selection.complete,choices:selection.choices};
}
export function productSelectionUrl(base,product,choices={},quantity=1){
 const u=new URL(base);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error('selection_base_invalid');
 const id=Number(product?.id),selected=validatedChoices(product,choices);
 if(!Number.isSafeInteger(id)||id<1||!selected||!Number.isSafeInteger(quantity)||quantity<1||quantity>999)throw Error('selection_invalid');
 u.search='';u.hash='';u.searchParams.set('produto',String(id));u.searchParams.set('quantidade',String(quantity));
 for(const key of Object.keys(selected.choices).sort())u.searchParams.set('opcao.'+key,selected.choices[key]);
 return u.href;
}
export function clearProductSelectionUrl(base){
 const u=new URL(base);for(const key of [...u.searchParams.keys()])if(key==='produto'||key==='quantidade'||key.startsWith('opcao.'))u.searchParams.delete(key);return u.href;
}
export function readProductSelection(search,products){
 const params=search instanceof URLSearchParams?search:new URLSearchParams(search||'');
 if(!params.has('produto'))return null;
 if(params.toString().length>12000||params.getAll('produto').length!==1||params.getAll('quantidade').length>1)return {invalid:true};
 const id=params.get('produto');if(!/^[1-9]\d*$/.test(id))return {invalid:true};
 const product=products.find(p=>String(p.id)===id&&p.ativo!==false&&p.is_available!==false);if(!product)return {invalid:true};
 const quantityRaw=params.get('quantidade')||'1';if(!/^[1-9]\d{0,2}$/.test(quantityRaw))return {invalid:true};
 const choices={};for(const [key,value]of params){
  if(!key.startsWith('opcao.'))continue;
  const group=key.slice(6);if(forbidden.has(group)||Object.hasOwn(choices,group)||group.length>120||value.length>300)return {invalid:true};
  choices[group]=value;
 }
 const selected=validatedChoices(product,choices);if(!selected)return {invalid:true};
 return {product,choices:selected.choices,quantity:Number(quantityRaw),complete:selected.complete,presentation:productPresentation(product,selected.choices)};
}
export function selectionSearchParams(values){
 const p=new URLSearchParams();for(const [k,value]of Object.entries(values||{}))for(const v of Array.isArray(value)?value:[value])if(v!=null)p.append(k,String(v));return p;
}
export function productSelectionMetadata(company,products,search,base){
 const selected=readProductSelection(search,products);if(!company||!selected||selected.invalid)return null;
 const p=selected.presentation,product=selected.product;
 const value=p.complete&&p.price!=null&&product.tipo_preco!=='sob_consulta'?(product.tipo_preco==='a_partir_de'?'A partir de ':'Preço por item: ')+'R$ '+p.price.toFixed(2).replace('.',','):'Valor conforme as opções e confirmação da loja';
 const title=p.name.slice(0,250),description=`${company.titulo_publico||company.nome}. ${title}. Quantidade de compra: ${selected.quantity}. ${value}.`;
 const root=new URL('/'+encodeURIComponent(company.slug),base),url=productSelectionUrl(root.href,product,selected.choices,selected.quantity);
 const images=p.image?[new URL(p.image,root).href]:[];
 return {title,description,openGraph:{title,description,url,type:'website',...(images.length?{images}: {})},twitter:{card:images.length?'summary_large_image':'summary',title,description,...(images.length?{images}:{})}};
}
