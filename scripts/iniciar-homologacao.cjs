const {spawn}=require('node:child_process');
const pg=require('pg');
async function start(){
 const {configuracaoHomologacao,validarBancoHomologacao}=await import('../lib/homologacaoRuntime.mjs');
 const config=configuracaoHomologacao(),pool=new pg.Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:10000,
  ssl:process.env.DATABASE_SSL==='true'?{rejectUnauthorized:false}:undefined});
 try{
  const client=await pool.connect();
  try{
   await client.query('BEGIN READ ONLY');
   const schema=(await client.query("SELECT current_database() AS bank,to_regprocedure('public.nexora_guard_enter(jsonb,text)') IS NOT NULL AND to_regprocedure('public.nexora_guard_handoff(jsonb,text)') IS NOT NULL AND to_regprocedure('public.nexora_guard_finish(text,text,boolean)') IS NOT NULL AS guard_ok,to_regclass('public.nexora_commercial_outbox') IS NOT NULL AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='solicitacoes_orcamento' AND column_name='referencia') AND to_regprocedure('public.nexora_outgoing_origin_pending(integer,text[],bigint,bigint)') IS NOT NULL AS quote_schema_ok")).rows[0];
   // Não consultar tabela ausente; nenhuma migração é executada pelo startup.
   if(!schema.quote_schema_ok)throw Error('HOMO_SCHEMA_INCOMPLETO');
   schema.sends_enabled=(await client.query('SELECT EXISTS(SELECT 1 FROM nexora_commercial_settings WHERE sends_enabled) AS enabled')).rows[0].enabled;
   const companies=(await client.query('SELECT slug,n8n_instance,ativo,bloqueado,whatsapp,n8n_kitchen_whatsapp FROM catalogo_empresas')).rows;
   validarBancoHomologacao(schema,companies,config);
  }finally{await client.query('ROLLBACK').catch(()=>{});client.release();}
 }finally{await pool.end();}
 console.log('NEXORA_MULTIEMPRESAS_HOMO_PREFLIGHT_OK_SEM_ENVIOS');
 const child=spawn(process.execPath,['server.js'],{stdio:'inherit',env:process.env});
 for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>child.kill(signal));
 child.on('exit',code=>process.exit(code??1));child.on('error',()=>process.exit(1));
}
start().catch(error=>{
 const message=typeof error?.message==='string'&&/^HOMO_[A-Z_]+$/.test(error.message)?error.message:'HOMO_VERIFICACAO_FALHOU';
 console.error('HOMOLOGACAO_NAO_INICIADA ['+message+']. Nenhum servidor foi iniciado.');process.exit(1);
});
