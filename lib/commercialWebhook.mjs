import crypto from 'node:crypto';
export function commercialAuthorized(request,secret){
 const value=request.headers.get('x-nexora-commercial-secret')||'';
 if(typeof secret!=='string'||secret.length<32)return false;
 const actual=Buffer.from(value),expected=Buffer.from(secret);
 return actual.length===expected.length&&crypto.timingSafeEqual(actual,expected);
}
export function companyOutgoingEvent(payload){
 if(!payload||!['messages.upsert','MESSAGES_UPSERT','send.message','SEND_MESSAGE'].includes(payload.event))return null;
 const apiSent=['send.message','SEND_MESSAGE'].includes(payload.event);
 const data=payload.data,key=data?.key;
 if(!key||key.fromMe!==true||typeof key.id!=='string'||!key.id.trim())return null;
 const primary=String(key.remoteJid||'');
 // Aceitar PN alternativo somente quando o próprio evento autenticado associa o LID a ele.
 const jid=/^\d+@lid$/.test(primary)?String(key.remoteJidAlt||''):primary;
 if(!/^55\d{10,11}@s\.whatsapp\.net$/.test(jid))return null;
 const epoch=Number(data.messageTimestamp);
 if(!Number.isSafeInteger(epoch)||epoch<=0)throw Error('commercial_message_timestamp_required');
 if(typeof payload.instance!=='string'||!payload.instance.trim())throw Error('commercial_instance_required');
 return {instance:payload.instance,fromMe:true,group:false,messageId:key.id,customerPhone:jid.split('@')[0],occurredAt:new Date(epoch*1000),...(apiSent?{apiSent:true}:{})};
}
