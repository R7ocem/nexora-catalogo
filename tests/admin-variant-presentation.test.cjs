const assert=require('node:assert/strict'),fs=require('node:fs');
function extractFunction(src,name){const start=src.indexOf('function '+name+'(');assert(start>=0,name);let depth=0,quote=null,escape=false,begun=false,end=start;for(;end<src.length;end++){const c=src[end];if(quote){if(escape){escape=false;continue;}if(c==='\\'){escape=true;continue;}if(c===quote)quote=null;continue;}if(c==='\''||c==='"'||c==='`'){quote=c;continue;}if(c==='{'){depth++;begun=true;}if(c==='}'&&--depth===0&&begun){end++;break;}}return src.slice(start,end);}
const route=fs.readFileSync('app/admin/products/route.js','utf8'),page=fs.readFileSync('app/admin/page.js','utf8');
const src=['texto','normalizarChave','numero','numeroOpcional','inteiroNaoNegativo','parseParChaveValor','variacoesDoTexto'].map(n=>extractFunction(route,n)).join('\n');
const parse=new Function(src+'\nreturn variacoesDoTexto;')(),format=new Function(extractFunction(page,'variacoesParaTexto')+'\nreturn variacoesParaTexto;')();
const input='Embalagem: 25, 50\nCor: Branco, Azul\nCombinacao: Embalagem=50; Cor=Azul; Preco=25; Estoque=2; SKU=PAC-50-AZ; Imagem_URL=https://images.invalid/azul.png; Titulo_variacao=Pacote azul 50';
const parsed=parse(input),combo=parsed.find(x=>x.tipo==='combinacoes').combinacoes[0];
assert.deepEqual(combo.escolhas,{Embalagem:'50',Cor:'Azul'});assert.equal(combo.preco,25);assert.equal(combo.stock_quantity,2);assert.equal(combo.imagem_url,'https://images.invalid/azul.png');assert.equal(combo.titulo,'Pacote azul 50');
assert.deepEqual(parse(format(parsed)),parsed);
for(const url of ['javascript:alert(1)','https://user:pass@images.invalid/x'])assert(!parse('Cor: Azul\nCombinacao: Cor=Azul; Preco=1; Imagem_URL='+url).find(x=>x.tipo==='combinacoes').combinacoes[0].imagem_url);
const normal=parse('Imagem: Flores\nCombinacao: Imagem=Flores; Preco=1').find(x=>x.tipo==='combinacoes').combinacoes[0];assert.equal(normal.escolhas.Imagem,'Flores');
console.log(JSON.stringify({status:'PASS_ADMIN_VARIANT_PRESENTATION',checks:5,network:0}));
