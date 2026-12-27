import {redirect} from 'next/navigation';
import {getPool} from '../../../../lib/db';
import {getCurrentUser,isTrustedAdminRequest} from '../../../../lib/auth';
import {updatePanelOrderStatus} from '../../../../lib/orderStatus.mjs';

export async function POST(request){
 if(!isTrustedAdminRequest(request))return new Response('Forbidden',{status:403});
 const user=await getCurrentUser();
 if(!user)return new Response('Unauthorized',{status:401});
 const data=await request.formData();
 const companyId=Number(data.get('empresa_id')),orderId=String(data.get('pedido_id')||'').trim(),action=String(data.get('acao')||'').trim();
 const requestedFilter=String(data.get('filtro')||'novo');
 const filter=['novo','em_preparo','pronto','saiu_entrega','finalizado'].includes(requestedFilter)?requestedFilter:'novo';
 let result;
 try{result=await updatePanelOrderStatus(getPool(),{companyId,orderId,action,userId:Number(user.id)});}
 catch{
  // An uncertain action is never resent automatically; expose no provider details.
  redirect('/admin?painel=pedidos&pedidos='+encodeURIComponent(filter)+'&aviso_pedido=conferir#pedidos');
 }
 const params=new URLSearchParams({slug:result.company,painel:'pedidos',pedidos:filter});
 if(result.notification==='REVIEW')params.set('aviso_pedido','revisao');
 else if(result.changed&&!['ACCEPTED','NO_NOTICE'].includes(result.notification))params.set('aviso_pedido','sem_aviso');
 redirect('/admin?'+params.toString()+'#pedidos');
}
