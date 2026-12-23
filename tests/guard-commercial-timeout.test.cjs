const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const {PGlite}=require('@electric-sql/pglite');
const db=new PGlite(),checks=[],customer='5511999990001',session=customer+'_vivafestas';
const packet={business_id:'202',company:'viva-festas',numero:customer,user_id:customer,session_id:session,
 raw_instance:'vivafestas',evolution_instance:'vivafestas',source_verified:true,is_direct_message:true,
 has_supported_message:true,fromMe:false,event_type:'messages.upsert',store_authorized:false,mensagem:'menu'};
let sequence=0;
const enter=(wrapper=true,extra={})=>db.query('SELECT '+(wrapper?'nexora_guard_enter_commercial':'nexora_guard_enter')+'($1::jsonb,$2) r',
 [JSON.stringify({...packet,message_id:'timeout-lab-'+(++sequence),...extra}),'timeout-owner-'+sequence]).then(r=>r.rows[0].r);
const read=()=>db.query("SELECT mode,bot_enabled,state FROM n8n_conversations WHERE business_id='202' AND customer_phone=$1",[customer]).then(r=>r.rows[0]);
const memory=()=>db.query('SELECT * FROM memoria_comercial WHERE session_id=$1',[session]).then(r=>r.rows[0]);
const check=async(name,fn)=>{await seed();await fn();checks.push(name);};
async function seed(){
 await db.exec('TRUNCATE nexora_outgoing_observations,nexora_automation_intents,n8n_guard_inbox,n8n_conversations,n8n_conversation_events,memoria_comercial,solicitacoes_orcamento,nexora_commercial_outbox,pedidos RESTART IDENTITY CASCADE;');
 await db.query("INSERT INTO memoria_comercial(session_id,user_id,company,precisa_humano,lead_stage,updated_at,pedido_atual) VALUES($1,$2,'viva-festas',true,'aguardando_atendimento_humano',now()-interval '4 hours','{\"itens\":[{\"nome\":\"Item ficticio\",\"quantidade\":3}]}')",[session,customer]);
 await enter(false);
 await db.exec("UPDATE n8n_conversations SET human_since=now()-interval '4 hours',updated_at=now()-interval '4 hours';");
 await db.query("INSERT INTO solicitacoes_orcamento(empresa_id,telefone,ultima_humana_em,silencio_ate) VALUES(202,$1,now()-interval '121 minutes',now()-interval '1 minute')",[customer]);
}
(async()=>{try{
 await db.exec(`CREATE TABLE catalogo_empresas(id INTEGER PRIMARY KEY,slug TEXT,n8n_instance TEXT,ativo BOOLEAN DEFAULT true,bloqueado BOOLEAN DEFAULT false);
 INSERT INTO catalogo_empresas(id,slug,n8n_instance) VALUES(101,'savore','savoregourmet'),(202,'viva-festas','vivafestas');
 CREATE TABLE memoria_comercial(id SERIAL PRIMARY KEY,session_id TEXT UNIQUE,user_id TEXT,company TEXT,precisa_humano BOOLEAN,
 lead_stage TEXT,pedido_id TEXT,pedido_atual JSONB,updated_at TIMESTAMP DEFAULT now());
 CREATE TABLE solicitacoes_orcamento(id SERIAL PRIMARY KEY,empresa_id INTEGER,telefone TEXT,ultima_humana_em TIMESTAMPTZ,silencio_ate TIMESTAMPTZ);
 CREATE TABLE nexora_commercial_settings(empresa_id INTEGER PRIMARY KEY,human_quiet_minutes INTEGER DEFAULT 120);
 CREATE TABLE nexora_commercial_outbox(id SERIAL PRIMARY KEY,empresa_id INTEGER,destination TEXT,status TEXT);
 CREATE TABLE pedidos(pedido_id TEXT PRIMARY KEY,company TEXT,status TEXT,total NUMERIC);
 INSERT INTO nexora_commercial_settings VALUES(101,120),(202,120);`);
 await db.exec(fs.readFileSync(path.join(__dirname,'fixtures/guard-control.sql'),'utf8'));
 await db.exec(fs.readFileSync(path.join(__dirname,'fixtures/guard-v12.sql'),'utf8'));
 await db.exec(fs.readFileSync('sql/022_automated_message_origin.sql','utf8').replaceAll('current_database()',"'nexora_multiempresas_homologacao'"));
 const sql=fs.readFileSync('sql/021_commercial_guard_timeout.sql','utf8').replaceAll('current_database()',"'nexora_multiempresas_homologacao'");
 await db.exec(sql);
 const {commercialBotPolicy}=await import(pathToFileURL(path.resolve('lib/quoteAttendance.mjs')));
 await check('Reproduz regressao: politica BOT apos prazo, Guard legado continua HUMAN',async()=>{
  assert.equal((await commercialBotPolicy(db,202,customer)).bot_enabled,true);
  assert.equal((await enter(false)).session_guard.action,'IGNORE_HUMAN_MODE');
 });
 await check('Prazo vencido libera Guard e memoria; itens e orcamento preservados',async()=>{
  const before=await memory(),quote=(await db.query('SELECT * FROM solicitacoes_orcamento')).rows;
  const r=await enter();assert.equal(r.session_guard.action,'PROCESS');assert.equal(r.commercial_resume_applied,true);
  assert.equal((await read()).mode,'BOT');const after=await memory();assert.equal(after.precisa_humano,false);
  assert.equal(after.lead_stage,'menu_principal');assert.deepEqual(after.pedido_atual,before.pedido_atual);
  assert.deepEqual((await db.query('SELECT * FROM solicitacoes_orcamento')).rows,quote);
  assert.equal((await db.query("SELECT count(*)::int n FROM n8n_conversation_events WHERE event_name='COMMERCIAL_HUMAN_QUIET_EXPIRED'")).rows[0].n,1);
 });
 await check('Repeticao do mesmo MID nao repete transicao ou processamento',async()=>{
  const extra={message_id:'SAME-TIMEOUT-MID'};assert.equal((await enter(true,extra)).session_guard.action,'PROCESS');
  await db.query("SELECT nexora_guard_finish($1,'DONE',false)",['timeout-owner-'+sequence]);
  assert.equal((await enter(true,extra)).session_guard.action,'IGNORE_DUPLICATE');
  assert.equal((await db.query("SELECT count(*)::int n FROM n8n_conversation_events WHERE event_name='COMMERCIAL_HUMAN_QUIET_EXPIRED'")).rows[0].n,1);
 });
 await check('Resposta humana renovada impede retorno mesmo se HTTP anterior permitia',async()=>{
  await db.exec("UPDATE solicitacoes_orcamento SET ultima_humana_em=now()-interval '5 minutes',silencio_ate=now()+interval '115 minutes'");
  const before=await memory();const r=await enter();assert.equal(r.session_guard.action,'IGNORE_HUMAN_MODE');
  assert.equal(r.commercial_resume_applied,false);assert.equal((await read()).mode,'HUMAN');assert.deepEqual(await memory(),before);
 });
 await check('Mensagem QUEUED atual e ignorada quando a equipe responde durante espera',async()=>{
  await db.exec("UPDATE solicitacoes_orcamento SET ultima_humana_em=now()-interval '5 minutes',silencio_ate=now()+interval '115 minutes'");
  await db.query("INSERT INTO n8n_guard_inbox(business_id,message_id,customer_phone,session_id,status) VALUES('202','WAIT-THEN-HUMAN',$1,$2,'QUEUED')",[customer,session]);
  assert.equal((await enter(true,{message_id:'WAIT-THEN-HUMAN'})).session_guard.action,'IGNORE_HUMAN_MODE');
  assert.equal((await db.query("SELECT status FROM n8n_guard_inbox WHERE message_id='WAIT-THEN-HUMAN'")).rows[0].status,'IGNORED');
  await db.exec("UPDATE solicitacoes_orcamento SET ultima_humana_em=now()-interval '121 minutes',silencio_ate=now()-interval '1 minute'");
  assert.equal((await enter()).session_guard.action,'PROCESS');
 });
 await check('Reavaliacao da propria mensagem QUEUED pode retomar apos prazo',async()=>{
  await db.query("INSERT INTO n8n_guard_inbox(business_id,message_id,customer_phone,session_id,status) VALUES('202','OWN-WAIT',$1,$2,'QUEUED')",[customer,session]);
  assert.equal((await enter(true,{message_id:'OWN-WAIT'})).session_guard.action,'PROCESS');
 });
 await check('Outra mensagem em PROCESSING nao e cancelada ao iniciar atendimento',async()=>{
  await db.exec("UPDATE solicitacoes_orcamento SET ultima_humana_em=now()-interval '5 minutes',silencio_ate=now()+interval '115 minutes'");
  await db.query("INSERT INTO n8n_guard_inbox(business_id,message_id,customer_phone,session_id,status,owner) VALUES('202','RUNNING',$1,$2,'PROCESSING','OTHER-OWNER')",[customer,session]);
  await enter(true,{message_id:'RUNNING'});const r=(await db.query("SELECT status,owner FROM n8n_guard_inbox WHERE message_id='RUNNING'")).rows[0];
  assert.equal(r.status,'PROCESSING');assert.equal(r.owner,'OTHER-OWNER');
 });
 await check('Sem atendimento comercial documentado, HUMAN continua protegido',async()=>{
  await db.exec('TRUNCATE solicitacoes_orcamento');assert.equal((await enter()).session_guard.action,'IGNORE_HUMAN_MODE');assert.equal((await read()).mode,'HUMAN');
 });
 await check('Prazo inferior ao configurado nao libera HUMAN',async()=>{
  await db.exec("UPDATE solicitacoes_orcamento SET ultima_humana_em=now()-interval '121 minutes',silencio_ate=now()-interval '2 minutes'");
  assert.equal((await enter()).session_guard.action,'IGNORE_HUMAN_MODE');assert.equal((await memory()).precisa_humano,true);
 });
 await check('Novo pedido de humano no Guard prevalece sobre prazo antigo',async()=>{
  await db.exec("UPDATE n8n_conversations SET updated_at=now()-interval '1 minute',human_since=now()-interval '1 minute'");
  assert.equal((await enter()).session_guard.action,'IGNORE_HUMAN_MODE');assert.equal((await memory()).precisa_humano,true);
 });
 await check('Nova solicitacao humana na memoria prevalece sobre prazo antigo',async()=>{
  await db.exec("UPDATE memoria_comercial SET updated_at=now()-interval '1 minute'");assert.equal((await enter()).session_guard.action,'IGNORE_HUMAN_MODE');assert.equal((await read()).mode,'HUMAN');
 });
 for(const status of ['SENDING','REVIEW'])await check('Saida '+status+' impede reativacao automatica',async()=>{
  await db.query('INSERT INTO nexora_commercial_outbox(empresa_id,destination,status) VALUES(202,$1,$2)',[customer,status]);
  assert.notEqual((await enter()).session_guard.action,'PROCESS');assert.equal((await memory()).precisa_humano,true);assert.equal((await read()).mode,'HUMAN');
 });
 await check('Guard com REVIEW preserva locks e nao e liberado por tempo',async()=>{
  await db.query("INSERT INTO n8n_guard_inbox(business_id,message_id,customer_phone,session_id,status) VALUES('202','UNRESOLVED',$1,$2,'REVIEW')",[customer,session]);
  assert.notEqual((await enter()).session_guard.action,'PROCESS');assert.equal((await read()).mode,'HUMAN');
 });
 await check('Bot desabilitado explicitamente nao e reabilitado',async()=>{
  await db.exec("UPDATE n8n_conversations SET mode='BOT',bot_enabled=false");assert.notEqual((await enter()).session_guard.action,'PROCESS');assert.equal((await read()).bot_enabled,false);
 });
 await check('Comando autorizado da loja passa sem desfazer handoff',async()=>{
  assert.equal((await enter(true,{store_authorized:true,mensagem:'77'})).session_guard.action,'PROCESS');assert.equal((await read()).mode,'HUMAN');assert.equal((await memory()).precisa_humano,true);
 });
 await check('Identidade e origem invalidas nao alteram memoria',async()=>{
  const before=await memory();await assert.rejects(enter(true,{source_verified:false}),/unverified_webhook_source/);
  await assert.rejects(enter(true,{company:'savore'}),/business_instance_mismatch/);assert.deepEqual(await memory(),before);assert.equal((await read()).mode,'HUMAN');
 });
 await check('Mesma pessoa em Savore nao e afetada pelo retorno Viva',async()=>{
  await db.query("INSERT INTO memoria_comercial(session_id,user_id,company,precisa_humano,lead_stage,updated_at) VALUES($1,$2,'savore',true,'aguardando_atendimento_humano',now()-interval '4 hours')",[customer+'_savoregourmet',customer]);
  const before=(await db.query("SELECT * FROM memoria_comercial WHERE company='savore'")).rows;
  await enter();assert.deepEqual((await db.query("SELECT * FROM memoria_comercial WHERE company='savore'")).rows,before);
 });
 await check('Variacao brasileira do nono digito encontra o mesmo prazo',async()=>{
  await db.query('UPDATE solicitacoes_orcamento SET telefone=$1',[customer.slice(0,4)+customer.slice(5)]);assert.equal((await enter()).session_guard.action,'PROCESS');
 });
 await check('Outro cliente com prazo ativo nao bloqueia ou e alterado',async()=>{
  await db.exec("INSERT INTO solicitacoes_orcamento(empresa_id,telefone,ultima_humana_em,silencio_ate) VALUES(202,'5511999990003',now(),now()+interval '120 minutes')");
  assert.equal((await enter()).session_guard.action,'PROCESS');assert.equal((await db.query("SELECT silencio_ate>now() active FROM solicitacoes_orcamento WHERE telefone='5511999990003'")).rows[0].active,true);
 });
 await check('Pedido confirmado e itens continuam intactos; retorna ao acompanhamento',async()=>{
  await db.exec("INSERT INTO pedidos VALUES('CAT-LAB-KEEP','viva-festas','confirmado',25); UPDATE memoria_comercial SET pedido_id='CAT-LAB-KEEP'");
  const before=(await db.query('SELECT * FROM pedidos')).rows,item=(await memory()).pedido_atual;await enter();
  assert.equal((await memory()).lead_stage,'aguardando_aceite_loja');assert.equal((await memory()).pedido_id,'CAT-LAB-KEEP');
  assert.deepEqual((await memory()).pedido_atual,item);assert.deepEqual((await db.query('SELECT * FROM pedidos')).rows,before);
 });
 await check('Resposta humana documentada sem orcamento tambem pode expirar a pausa',async()=>{
  await db.exec('TRUNCATE solicitacoes_orcamento');
  await db.query("INSERT INTO nexora_outgoing_observations(empresa_id,message_id,destination,occurred_at,status,quiet_until) VALUES(202,'PLAIN-HUMAN',$1,now()-interval '121 minutes','HUMAN',now()-interval '1 minute')",[customer]);
  assert.equal((await enter()).session_guard.action,'PROCESS');assert.equal((await memory()).precisa_humano,false);
 });
 await check('Novo silencio humano sem orcamento permanece protegido',async()=>{
  await db.exec('TRUNCATE solicitacoes_orcamento');
  await db.query("INSERT INTO nexora_outgoing_observations(empresa_id,message_id,destination,occurred_at,status,quiet_until) VALUES(202,'RECENT-HUMAN',$1,now(),'HUMAN',now()+interval '120 minutes')",[customer]);
  assert.equal((await enter()).session_guard.action,'IGNORE_HUMAN_MODE');assert.equal((await memory()).precisa_humano,true);
 });
 await check('Origem incerta surgida depois da politica HTTP bloqueia Guard ainda em BOT',async()=>{
  await db.exec("UPDATE n8n_conversations SET mode='BOT',bot_enabled=true,state='ORDER';UPDATE memoria_comercial SET precisa_humano=false,lead_stage='menu_principal'");
  await db.query("INSERT INTO nexora_automation_intents(empresa_id,destination,purpose,source_key) VALUES(202,$1,'BOT_REPLY','RACE-PENDING')",[customer]);
  await db.query("INSERT INTO n8n_guard_inbox(business_id,message_id,customer_phone,session_id,status) VALUES('202','ORIGIN-WAIT',$1,$2,'QUEUED')",[customer,session]);
  assert.equal((await enter(true,{message_id:'ORIGIN-WAIT'})).session_guard.action,'IGNORE_HUMAN_MODE');assert.equal((await db.query("SELECT status FROM n8n_guard_inbox WHERE message_id='ORIGIN-WAIT'")).rows[0].status,'IGNORED');
 });
 console.log(JSON.stringify({status:'PASS_LOCAL_PGLITE_NOT_NATIVE',checks:checks.length,results:checks,real_database:0,real_http:0,real_whatsapp:0}));
}finally{await db.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
