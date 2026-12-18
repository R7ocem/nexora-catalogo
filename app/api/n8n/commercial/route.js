import {getPool} from '../../../../lib/db';
import {commercialAuthorized,companyOutgoingEvent} from '../../../../lib/commercialWebhook.mjs';
import {observeCompanyMessage,commercialBotPolicy} from '../../../../lib/quoteAttendance.mjs';
import {runCommercialDispatcher} from '../../../../lib/commercialDispatcher.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function POST(request){
 // Credencial de escrita própria; o token de LEITURA do catálogo não autoriza este endpoint.
 if(!commercialAuthorized(request,process.env.NEXORA_COMMERCIAL_WEBHOOK_SECRET))return Response.json({error:'unauthorized'},{status:401});
 const body=await request.json().catch(()=>null);if(!body)return Response.json({error:'invalid_request'},{status:400});
 const pool=getPool();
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
