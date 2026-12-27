import {getPool} from '../../../../lib/db';
import {commercialAuthorized,companyOutgoingEvent} from '../../../../lib/commercialWebhook.mjs';
import {observeCompanyMessage,commercialBotPolicy} from '../../../../lib/quoteAttendance.mjs';
import {runCommercialDispatcher} from '../../../../lib/commercialDispatcher.mjs';
import {dispatchGuardReply,dispatchGuardReplies} from '../../../../lib/guardReplyDispatcher.mjs';
import {receiveCommercialMessage,processQueuedCommercialMessage} from '../../../../lib/commercialReceiver.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function POST(request){
 // Credencial de escrita própria; o token de LEITURA do catálogo não autoriza este endpoint.
 const secret=process.env.NEXORA_COMMERCIAL_WEBHOOK_SECRET;
 if(!secret||secret===process.env.N8N_CATALOG_TOKEN||secret===process.env.AUTH_SECRET||!commercialAuthorized(request,secret))return Response.json({error:'unauthorized'},{status:401});
 const body=await request.json().catch(()=>null);if(!body)return Response.json({error:'invalid_request'},{status:400});
 const pool=getPool();
 if(body.action==='receive'){
  try{const result=await receiveCommercialMessage(pool,body);return Response.json(result,{status:result.kind==='REQUIRES_REVIEW'?503:200});}
  catch(e){return Response.json({error:'commercial_incoming_refused'},{status:/^inbound_/.test(e?.message||'')?400:503});}
 }
 if(body.action==='process_incoming'){
  try{const result=await processQueuedCommercialMessage(pool,body);return Response.json(result,{status:result.kind==='REQUIRES_REVIEW'?503:200});}
  catch(e){return Response.json({error:'commercial_processing_refused'},{status:/^inbound_/.test(e?.message||'')?400:503});}
 }
 if(body.action==='guard_reply'){
  try{const result=await dispatchGuardReply(pool,body);return Response.json(result,{status:result.kind==='REVIEW'?503:result.kind==='SENDS_DISABLED'?409:200});}
  catch(e){return Response.json({error:'commercial_reply_refused'},{status:/^reply_/.test(e?.message||'')?400:503});}
 }
 if(body.action==='guard_replies'){
  try{const result=await dispatchGuardReplies(pool,body);const failed=result.results.some(r=>['REVIEW','SENDS_DISABLED','ORIGIN_UNCERTAIN'].includes(r.kind));return Response.json(result,{status:failed?503:200});}
  catch(e){return Response.json({error:'commercial_replies_refused'},{status:/^reply_/.test(e?.message||'')?400:503});}
 }
 if(body.action==='tick'){
  try{
   const companies=(await pool.query("SELECT c.id FROM catalogo_empresas c JOIN nexora_commercial_settings s ON s.empresa_id=c.id WHERE c.ativo AND NOT coalesce(c.bloqueado,false) AND s.sends_enabled ORDER BY c.id")).rows;
   const results=[];for(const c of companies)results.push({company_id:c.id,...await runCommercialDispatcher(pool,c.id)});
   return Response.json({success:true,results});
  }catch{return Response.json({error:'commercial_tick_failed'},{status:503});}
 }
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const parsed=body.action==='policy'?{instance:body.instance}:companyOutgoingEvent(body);
  if(!parsed){await client.query('COMMIT');return Response.json({kind:'IGNORED'});}
  const companies=(await client.query('SELECT id,slug FROM catalogo_empresas WHERE n8n_instance=$1 AND ativo AND NOT coalesce(bloqueado,false) ORDER BY id FOR UPDATE',[parsed.instance])).rows;
  if(companies.length!==1||(body.company&&body.company!==companies[0].slug))throw Error('commercial_business_identity');
  const company=companies[0];
  const result=body.action==='policy'?await commercialBotPolicy(client,company.id,body.customer_phone):await observeCompanyMessage(client,{...parsed,companyId:company.id,instanceVerified:true});
  await client.query('COMMIT');return Response.json(result);
 }catch{await client.query('ROLLBACK');return Response.json({error:'commercial_event_refused'},{status:400});}finally{client.release();}
}
