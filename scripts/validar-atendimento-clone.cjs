'use strict';
// Laboratorio: usa as mesmas funcoes do candidato, relogio injetado e ROLLBACK.
// Nao importa o dispatcher e nao possui HTTP, chave Evolution ou envio de mensagens.
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const BANK='nexora_multiempresas_homologacao';
function checkEnvironment(env){
 let url;try{url=new URL(env.DATABASE_URL);}catch{throw Error('CLONE_COMMERCIAL_DATABASE_URL');}
 if(env.NEXORA_HOMOLOGACAO!=='true'||!['postgres:','postgresql:'].includes(url.protocol)||decodeURIComponent(url.pathname)!=='/'+BANK||env.EVOLUTION_API_KEY)throw Error('CLONE_COMMERCIAL_ENVIRONMENT_REFUSED');
}
async function validate({client,lib,env=process.env}={}){
 checkEnvironment(env);
 if((await client.query('SELECT current_database() AS bank')).rows[0]?.bank!==BANK)throw Error('CLONE_COMMERCIAL_DATABASE_IDENTITY');
 const snapshot=async()=>{
  const values={};
  for(const name of ['pedidos','pedido_itens','catalogo_empresas','catalogo_produtos','memoria_comercial','solicitacoes_orcamento','nexora_commercial_outbox','nexora_commercial_events','nexora_commercial_settings','nexora_automation_intents','nexora_outgoing_observations']){
   const exists=(await client.query('SELECT to_regclass($1) AS relation',['public.'+name])).rows[0].relation;
   values[name]=exists?(await client.query(`SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text) AS digest FROM ${name} t`)).rows[0].digest:null;
  }
  return values;
 };
 const initial=await snapshot();
 if((await client.query('SELECT 1 FROM nexora_commercial_settings WHERE sends_enabled LIMIT 1')).rows.length)throw Error('CLONE_COMMERCIAL_SENDS_MUST_BE_DISABLED');
 const checks=[];let current='BEGIN',started=false;
 const check=async(name,fn)=>{current=name;await fn();checks.push(name);};
 try{
  await client.query('BEGIN');started=true;
  await client.query("SET LOCAL statement_timeout='20s'");
  const companies=(await client.query("SELECT id,slug,n8n_instance FROM catalogo_empresas WHERE slug IN('savore','viva-festas') AND ativo AND NOT coalesce(bloqueado,false) ORDER BY id FOR UPDATE")).rows;
  const viva=companies.find(c=>c.slug==='viva-festas'),savore=companies.find(c=>c.slug==='savore');
  if(companies.length!==2||viva?.n8n_instance!=='vivafestas'||savore?.n8n_instance!=='savoregourmet')throw Error('CLONE_COMMERCIAL_COMPANIES_REFUSED');
  const start=new Date((await client.query('SELECT now() AS instant')).rows[0].instant),at=n=>new Date(start.getTime()+n*60000);
  let customer;
  for(let i=0;i<5;i++){
   const candidate='5511999'+crypto.randomInt(100000,999999);
   const aliases=lib.commercialPhoneAliases(candidate);
   const used=(await client.query('SELECT 1 FROM solicitacoes_orcamento WHERE telefone=ANY($1::text[]) UNION ALL SELECT 1 FROM pedidos WHERE telefone=ANY($1::text[]) LIMIT 1',[aliases])).rows.length;
   if(!used){customer=candidate;break;}
  }
  if(!customer)throw Error('CLONE_COMMERCIAL_SYNTHETIC_PARTICIPANT');
  const quote=async c=>(await client.query("INSERT INTO solicitacoes_orcamento(empresa_id,referencia,cliente,telefone,itens,status,criado_em,atualizado_em) VALUES($1,$2,'Laboratorio temporario',$3,'[]','novo',$4,$4) RETURNING *",[c.id,'ORC-HOMO-CLOCK-'+crypto.randomUUID(),customer,start])).rows[0];
  const a=await quote(viva),b=await quote(savore);
  const row=async q=>(await client.query('SELECT * FROM solicitacoes_orcamento WHERE id=$1',[q.id])).rows[0];
  const messages=async q=>(await client.query('SELECT * FROM nexora_commercial_outbox WHERE quote_id=$1 ORDER BY id',[q.id])).rows;
  const staff=(q,c,id,minute)=>lib.observeCompanyMessage(client,{companyId:c.id,instance:c.n8n_instance,instanceVerified:true,fromMe:true,group:false,customerPhone:customer,messageId:id,occurredAt:at(minute)},at(minute));
  const outcome=(q,c,value,minute,extra={})=>lib.registerQuoteOutcome(client,{companyId:c.id,reference:q.referencia,outcome:value,actor:'laboratorio_rollback',eventKey:'clock-'+crypto.randomUUID(),reason:'Teste controlado sem envio ou receita real',...extra},at(minute));
  const acceptSimulated=async(q,kind,minute)=>{
   const m=(await messages(q)).find(m=>m.kind===kind&&m.status==='QUEUED');assert(m);
   assert(await lib.claimCommercialMessage(client,q.empresa_id,m.id,at(minute)));
   const mid='SIMULADO-SEM-HTTP-'+crypto.randomUUID();
   assert(await lib.finishCommercialMessage(client,q.empresa_id,m.id,{accepted:true,providerMessageId:mid},at(minute)));
   return mid;
  };
  await lib.prepareQuoteMessages(client,viva.id,a.referencia,start);
  await lib.prepareQuoteMessages(client,savore.id,b.referencia,start);
  await check('DEFAULTS_5_120_1440_AND_SENDS_DISABLED',async()=>{
   for(const c of companies){const s=(await client.query('SELECT * FROM nexora_commercial_settings WHERE empresa_id=$1',[c.id])).rows[0];assert.deepEqual([s.reminder_minutes,s.human_quiet_minutes,s.recovery_minutes,s.sends_enabled],[5,120,1440,false]);}
  });
  await check('PREPARE_IDEMPOTENT_AND_TENANT_SCOPED',async()=>{await lib.prepareQuoteMessages(client,viva.id,a.referencia,start);assert.equal((await messages(a)).length,2);assert.equal((await messages(b)).length,2);assert((await messages(a)).every(m=>m.empresa_id===viva.id));});
  // Esta habilitacao existe SOMENTE na transacao nao commitada; nenhum worker a ve.
  await client.query('UPDATE nexora_commercial_settings SET sends_enabled=true WHERE empresa_id=ANY($1::int[])',[companies.map(c=>c.id)]);
  const automatedMid=await acceptSimulated(a,'QUOTE_ACK',0);await acceptSimulated(a,'QUOTE_STORE',0);
  await check('KNOWN_AUTOMATED_MID_DOES_NOT_START_HUMAN',async()=>{assert.equal((await staff(a,viva,automatedMid,1)).kind,'AUTOMATED_MESSAGE');assert.equal((await row(a)).status,'novo');});
  await check('REMINDER_AFTER_FIVE_MINUTES_WITHOUT_DUPLICATE',async()=>{
   await lib.collectDueQuoteMessages(client,viva.id,at(4));assert(!(await messages(a)).some(m=>m.kind==='QUOTE_REMINDER'));
   await lib.collectDueQuoteMessages(client,viva.id,at(5));await lib.collectDueQuoteMessages(client,viva.id,at(5));assert.equal((await messages(a)).filter(m=>m.kind==='QUOTE_REMINDER').length,1);
  });
  await check('HUMAN_CANCELS_REMINDER_AND_OTHER_COMPANY_STAYS_OPEN',async()=>{
   await staff(a,viva,'SIMULADO-HUMANO-'+crypto.randomUUID(),6);
   const r=await row(a);assert.equal(r.status,'em_atendimento');assert.equal(new Date(r.silencio_ate).getTime(),at(126).getTime());
   assert((await messages(a)).filter(m=>m.kind==='QUOTE_REMINDER').every(m=>m.status==='CANCELLED'));assert.equal((await row(b)).status,'novo');
  });
  await check('QUIET_PERIOD_RENEWS_AND_DELAYED_EVENT_DOES_NOT_SHORTEN',async()=>{
   await staff(a,viva,'SIMULADO-HUMANO-'+crypto.randomUUID(),10);await staff(a,viva,'SIMULADO-ATRASADO-'+crypto.randomUUID(),8);
   assert.equal(new Date((await row(a)).silencio_ate).getTime(),at(130).getTime());
  });
  await check('POLICY_HUMAN_BEFORE_120_AND_BOT_AT_EXPIRY',async()=>{
   assert.equal((await lib.commercialBotPolicy(client,viva.id,customer,at(129))).mode,'HUMAN');assert.equal((await lib.commercialBotPolicy(client,viva.id,customer,at(130))).mode,'BOT');
   assert.equal((await lib.commercialBotPolicy(client,savore.id,customer,at(129))).mode,'BOT');assert.equal((await row(a)).status,'em_atendimento');
  });
  await check('EXPLICIT_NO_SALE_SCHEDULES_24_HOURS',async()=>{await outcome(a,viva,'sem_venda',131);assert.equal(new Date((await row(a)).recuperar_em).getTime(),at(1571).getTime());});
  await check('RECOVERY_ONLY_AFTER_24_HOURS_AND_ONCE',async()=>{
   await lib.collectDueQuoteMessages(client,viva.id,at(1570));assert(!(await messages(a)).some(m=>m.kind==='QUOTE_RECOVERY'));
   await lib.collectDueQuoteMessages(client,viva.id,at(1571));await lib.collectDueQuoteMessages(client,viva.id,at(1571));assert.equal((await messages(a)).filter(m=>m.kind==='QUOTE_RECOVERY').length,1);
   await acceptSimulated(a,'QUOTE_RECOVERY',1571);await lib.collectDueQuoteMessages(client,viva.id,at(3000));assert.equal((await messages(a)).filter(m=>m.kind==='QUOTE_RECOVERY').length,1);
  });
  await check('RECORDED_SALE_BLOCKS_RECOVERY_FOR_SAVORE',async()=>{await outcome(b,savore,'venda_registrada',15,{amount:42.10});await lib.collectDueQuoteMessages(client,savore.id,at(3000));assert(!(await messages(b)).some(m=>m.kind==='QUOTE_RECOVERY'));assert.equal(Number((await row(b)).receita_informada),42.10);});
  await client.query('ROLLBACK');started=false;
  await check('ROLLBACK_RESTORES_ALL_BUSINESS_ROWS_AND_SETTINGS',async()=>{assert.deepEqual(await snapshot(),initial);});
  return {status:'CLONE_COMMERCIAL_CLOCK_ROLLBACK_OK',bank:BANK,checks:checks.length,passed:checks,transaction:'ROLLED_BACK',clock:'injected; server clock unchanged',real_http_calls:0,real_messages:0,business_rows_preserved:true,limitation:'Temporary fixtures and simulated acceptance only; SERIAL sequences can have gaps after rollback. Does not prove n8n observer or real WhatsApp delivery.'};
 }catch(error){error.check=current;throw error;}finally{if(started)await client.query('ROLLBACK');}
}
async function main(){
 checkEnvironment(process.env);
 const {Client}=require('pg'),lib=await import('../lib/quoteAttendance.mjs');
 const client=new Client({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_SSL==='true'?{rejectUnauthorized:false}:false});
 await client.connect();try{return await validate({client,lib});}finally{await client.end();}
}
if(require.main===module)main().then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(JSON.stringify({status:'CLONE_COMMERCIAL_CLOCK_ROLLBACK_REFUSED',check:e.check||'PREFLIGHT',reason:/^[A-Z0-9_]+$/.test(e.message)?e.message:'ASSERTION_OR_DATABASE_FAILURE_NO_PRIVATE_DETAILS'}));process.exitCode=1;});
module.exports={validate,checkEnvironment};
