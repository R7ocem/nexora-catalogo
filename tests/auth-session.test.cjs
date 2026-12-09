const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict');
(async()=>{
 const source=fs.readFileSync('lib/auth.js','utf8').replace(/^import .+;\r?\n/gm,'').replace(/export async function /g,'async function ').replace(/export function /g,'function ');
 const secretBefore=process.env.AUTH_SECRET;process.env.AUTH_SECRET='LOCAL-FAKE-SESSION-TEST-SECRET-123456';
 const jar=new Map(),options=new Map();let queries=0,active=true;
 const cookies=async()=>({get:name=>jar.has(name)?{value:jar.get(name)}:undefined,set:(name,value,opts)=>{jar.set(name,value);options.set(name,opts);},delete:name=>jar.delete(name)});
 const query=async(sql,params)=>{queries++;assert(sql.includes('ativo = true'));assert.deepEqual(params,[7]);return{rows:active?[{id:7,empresa_id:2,papel:'empresa_admin',nome:'Operador teste'}]:[]};};
 const api=new Function('crypto','cookies','query',source+';return {setAdminSession,clearAdminSession,getCurrentUser,isTrustedAdminRequest};')(crypto,cookies,query),checks=[];
 const check=async(name,fn)=>{await fn();checks.push(name);};
 try{
  await check('Sessão criada com cookies assíncronos e usuário ativo consultado',async()=>{await api.setAdminSession({id:7});assert(jar.get('nexora_catalogo_session'));assert(options.get('nexora_catalogo_session').httpOnly);assert.equal(options.get('nexora_catalogo_session').sameSite,'lax');assert.equal((await api.getCurrentUser()).empresa_id,2);});
  const valid=jar.get('nexora_catalogo_session');
  await check('Assinatura adulterada não consulta usuário nem autoriza sessão',async()=>{const n=queries;jar.set('nexora_catalogo_session',valid+'x');assert.equal(await api.getCurrentUser(),null);assert.equal(queries,n);});
  await check('Conteúdo adulterado não concede papel ou empresa de outro usuário',async()=>{const n=queries;const [payload,signature]=valid.split('.');const claim=JSON.parse(Buffer.from(payload,'base64url'));claim.id=99;claim.empresa_id=1;claim.papel='nexora_admin';jar.set('nexora_catalogo_session',Buffer.from(JSON.stringify(claim)).toString('base64url')+'.'+signature);assert.equal(await api.getCurrentUser(),null);assert.equal(queries,n);});
  await check('Sessão expirada mesmo com assinatura válida não consulta banco',async()=>{const n=queries,payload=Buffer.from(JSON.stringify({id:7,exp:1})).toString('base64url'),signature=crypto.createHmac('sha256',process.env.AUTH_SECRET).update(payload).digest('base64url');jar.set('nexora_catalogo_session',payload+'.'+signature);assert.equal(await api.getCurrentUser(),null);assert.equal(queries,n);});
  await check('Usuário desativado perde acesso mesmo com cookie válido',async()=>{jar.set('nexora_catalogo_session',valid);active=false;assert.equal(await api.getCurrentUser(),null);active=true;});
  await check('Logout assíncrono apaga sessão e cookie legado',async()=>{jar.set('nexora_catalogo_admin','legacy');await api.clearAdminSession();assert.equal(jar.size,0);assert.equal(await api.getCurrentUser(),null);});
  await check('Requisição administrativa de outra origem é recusada',async()=>{assert.equal(api.isTrustedAdminRequest({headers:new Headers({host:'loja.test',origin:'https://outro.test'})}),false);assert.equal(api.isTrustedAdminRequest({headers:new Headers({host:'loja.test',origin:'https://loja.test'})}),true);});
  console.log(JSON.stringify({status:'PASS',checks:checks.length,scope:'session authentication with asynchronous cookie API'}));
 }finally{if(secretBefore===undefined)delete process.env.AUTH_SECRET;else process.env.AUTH_SECRET=secretBefore;}
})().catch(e=>{console.error(e);process.exitCode=1;});
