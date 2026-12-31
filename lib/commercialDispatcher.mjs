import { claimCommercialMessage,collectDueQuoteMessages,finishCommercialMessage,reviewStaleCommercialClaims,commercialPhoneAliases,revalidateCommercialClaim } from './quoteAttendance.mjs';
async function transaction(pool,fn){
 const client=await pool.connect();try{await client.query('BEGIN');const r=await fn(client);await client.query('COMMIT');return r;}
 catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
// Não faz retry. Um claim persistido com resultado desconhecido fica em REVIEW.
export async function runCommercialDispatcher(pool,companyId,{fetchImpl=fetch,env=process.env,now=()=>new Date()}={}){
 const plan=await transaction(pool,async client=>{
  const result=await collectDueQuoteMessages(client,companyId,now());
  await reviewStaleCommercialClaims(client,companyId,now());
  if(!result.enabled)return null;
  const company=(await client.query('SELECT id,n8n_instance FROM catalogo_empresas WHERE id=$1',[companyId])).rows[0];
  const pending=(await client.query("SELECT id FROM nexora_commercial_outbox WHERE empresa_id=$1 AND status='QUEUED' ORDER BY id LIMIT 10",[companyId])).rows;
  return {company,pending};
 });
 if(!plan)return {enabled:false,accepted:0,review:0};
 let base;try{base=new URL(env.EVOLUTION_API_URL);}catch{throw Error('commercial_dispatch_configuration');}
 if(!['http:','https:'].includes(base.protocol)||base.username||base.password||base.search||base.hash||!env.EVOLUTION_API_KEY||!plan.company.n8n_instance)throw Error('commercial_dispatch_configuration');
 const url=base.href.replace(/\/$/,''),headers={apikey:env.EVOLUTION_API_KEY,'Content-Type':'application/json'},instance=encodeURIComponent(plan.company.n8n_instance);
 const result={enabled:true,accepted:0,review:0,cancelled:0};
 for(const pending of plan.pending){
  const m=await transaction(pool,client=>claimCommercialMessage(client,companyId,pending.id,now()));if(!m)continue;
  let accepted=false,providerMessageId=null,cancelled=false;
  try{
   const connection=await fetchImpl(`${url}/instance/connectionState/${instance}`,{headers,signal:AbortSignal.timeout(10000)});
   const state=await connection.json();if(!connection.ok||state?.instance?.state!=='open')throw Error('commercial_instance_not_open');
   // O preflight pode demorar. Conferir atendimento/resultado novamente antes do POST.
   cancelled=!await transaction(pool,client=>revalidateCommercialClaim(client,companyId,m.id,plan.company.n8n_instance,now()));
   if(cancelled){result.cancelled++;continue;}
   const response=await fetchImpl(`${url}/message/sendText/${instance}`,{method:'POST',headers,signal:AbortSignal.timeout(10000),body:JSON.stringify({number:m.destination,text:m.body})});
   const data=await response.json();
   const remote=String(data?.key?.remoteJid||'');
   accepted=response.ok&&data?.key?.fromMe===true&&typeof data?.key?.id==='string'&&data.key.id.length>0&&remote.endsWith('@s.whatsapp.net')&&commercialPhoneAliases(m.destination).includes(remote.split('@')[0]);
   providerMessageId=accepted?data.key.id:null;
  }catch{accepted=false;}
  const persisted=await transaction(pool,client=>finishCommercialMessage(client,companyId,m.id,{accepted,providerMessageId},now()));
  result[persisted?'accepted':'review']++;
 }
 return result;
}
