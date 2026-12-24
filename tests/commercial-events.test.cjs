const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
(async()=>{
 const {companyOutgoingEvent:parse}=await import(pathToFileURL(path.resolve('lib/commercialWebhook.mjs'))),base={event:'send.message',instance:'vivafestas',data:{key:{fromMe:true,id:'PROVIDER-MID',remoteJid:'5511999992725@s.whatsapp.net'},messageTimestamp:Math.floor(Date.now()/1000)}};
 for(const event of ['send.message','SEND_MESSAGE']){const r=parse({...base,event});assert.equal(r.apiSent,true);assert.equal(r.instance,'vivafestas');assert.equal(r.customerPhone,'5511999992725');}
 for(const event of ['messages.upsert','MESSAGES_UPSERT'])assert.equal(parse({...base,event}).apiSent,undefined);
 for(const event of ['messages.update','send.message.update','unknown'])assert.equal(parse({...base,event}),null);
 assert.equal(parse({...base,data:{...base.data,key:{...base.data.key,fromMe:false}}}),null);
 assert.equal(parse({...base,data:{...base.data,key:{...base.data.key,remoteJid:'123@g.us'}}}),null);
 assert.equal(parse({...base,data:{...base.data,key:{...base.data.key,remoteJid:'123@lid',remoteJidAlt:'5511999992725@s.whatsapp.net'}}}).apiSent,true);
 assert.throws(()=>parse({...base,data:{...base.data,messageTimestamp:null}}),/timestamp_required/);
 console.log(JSON.stringify({status:'PASS_LOCAL_OUTGOING_EVENT_PROTOCOL',checks:7,real_http:0}));
})().catch(e=>{console.error(e);process.exitCode=1;});
