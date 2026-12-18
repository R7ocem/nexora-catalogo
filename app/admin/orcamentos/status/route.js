import crypto from 'node:crypto';
import { redirect } from 'next/navigation';
import { getPool } from '../../../../lib/db';
import { getCurrentUser,isTrustedAdminRequest } from '../../../../lib/auth';
import { registerQuoteOutcome } from '../../../../lib/quoteAttendance.mjs';
export async function POST(request){
 if(!isTrustedAdminRequest(request))return new Response('Forbidden',{status:403});
 const user=await getCurrentUser();if(!user)return new Response('Unauthorized',{status:401});
 const data=await request.formData(),id=Number(data.get('empresa_id'));
 const client=await getPool().connect();let slug='',failed=false;
 try{
  await client.query('BEGIN');
  const company=(await client.query("SELECT id,slug FROM catalogo_empresas WHERE id=$1 AND ativo AND NOT coalesce(bloqueado,false) AND ($2='nexora_admin' OR id=$3) FOR UPDATE",[id,user.papel,user.empresa_id])).rows[0];
  if(!company){await client.query('ROLLBACK');return new Response('Forbidden',{status:403});}
  slug=company.slug;
  await registerQuoteOutcome(client,{companyId:company.id,reference:String(data.get('referencia')||''),outcome:String(data.get('resultado')||''),amount:String(data.get('valor')||'').replace(',','.'),reason:String(data.get('motivo')||''),actor:String(user.id),eventKey:crypto.randomUUID()});
  await client.query('COMMIT');
 }catch{await client.query('ROLLBACK');failed=true;}finally{client.release();}
 if(!slug)return new Response('Não foi possível registrar.',{status:400});
 redirect(`/admin/orcamentos?slug=${encodeURIComponent(slug)}${failed?'&erro=registro':''}`);
}
