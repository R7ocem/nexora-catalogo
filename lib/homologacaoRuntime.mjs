export const BANCO_HOMOLOGACAO='nexora_multiempresas_homologacao';
function refuse(code){throw Error(code);}
function phone(value){let p=String(value||'').replace(/\D/g,'');if(/^\d{10,11}$/.test(p))p='55'+p;if(!/^55\d{10,11}$/.test(p))refuse('HOMO_TELEFONE_INVALIDO');return p;}
function canonical(value){const p=phone(value);return /^55\d{2}9[6-9]\d{7}$/.test(p)?p.slice(0,4)+p.slice(5):p;}
export function configuracaoHomologacao(env=process.env){
 if(env.NEXORA_HOMOLOGACAO!=='true')refuse('HOMO_MODO_INVALIDO');
 let url;try{url=new URL(env.DATABASE_URL);}catch{refuse('HOMO_DATABASE_URL_INVALIDA');}
 if(!['postgres:','postgresql:'].includes(url.protocol)||decodeURIComponent(url.pathname)!=='/'+BANCO_HOMOLOGACAO)refuse('HOMO_DATABASE_RECUSADO');
 if(String(env.AUTH_SECRET||'').length<32||String(env.N8N_CATALOG_TOKEN||'').length<32||env.AUTH_SECRET===env.N8N_CATALOG_TOKEN)refuse('HOMO_SEGREDOS_INVALIDOS');
 if(env.EVOLUTION_API_KEY)refuse('HOMO_ENVIO_REAL_RECUSADO');
 const destination=phone(env.HOMO_WHATSAPP_DESTINO),customer=phone(env.HOMO_CLIENTE_WHATSAPP),store=env.HOMO_LOJA_WHATSAPP?phone(env.HOMO_LOJA_WHATSAPP):'';
 if(canonical(destination)===canonical(customer)||store&&(canonical(store)===canonical(customer)||canonical(store)===canonical(destination)))refuse('HOMO_PARTICIPANTES_IGUAIS');
 return {bank:BANCO_HOMOLOGACAO,destination,customer,store};
}
export function validarBancoHomologacao(identity,companies,config){
 if(identity?.bank!==BANCO_HOMOLOGACAO)refuse('HOMO_IDENTIDADE_BANCO');
 if(identity.guard_ok!==true||identity.quote_schema_ok!==true)refuse('HOMO_SCHEMA_INCOMPLETO');
 if(identity.sends_enabled!==false)refuse('HOMO_ENVIO_REAL_RECUSADO');
 for(const [slug,instance] of [['savore','savoregourmet'],['viva-festas','vivafestas']])if(!companies.some(c=>c.slug===slug&&c.n8n_instance===instance&&c.ativo===true&&!c.bloqueado))refuse('HOMO_EMPRESAS_DIVERGENTES');
 const commercial=companies.flatMap(c=>[c.whatsapp,c.n8n_kitchen_whatsapp]).filter(Boolean).map(v=>{try{return canonical(v);}catch{return null;}});
 if(commercial.includes(canonical(config.destination))||commercial.includes(canonical(config.customer)))refuse('HOMO_PARTICIPANTE_COMERCIAL');
 return true;
}
export function empresaHomologacao(company,env=process.env){
 if(!company||env.NEXORA_HOMOLOGACAO!=='true')return company;
 const cfg=configuracaoHomologacao(env);
 return {...company,whatsapp:cfg.destination,n8n_kitchen_whatsapp:cfg.store,n8n_pix_key:'',n8n_pix_holder:'',
  titulo_publico:(company.titulo_publico||company.nome)+' — TESTE',aviso_titulo:'Ambiente de teste',
  aviso_texto:'Pedidos e orçamentos de teste. Nenhuma cobrança é realizada neste ambiente.'};
}
export function clienteHomologacaoPermitido(value,env=process.env){
 if(env.NEXORA_HOMOLOGACAO!=='true')return true;
 return canonical(value)===canonical(configuracaoHomologacao(env).customer);
}
