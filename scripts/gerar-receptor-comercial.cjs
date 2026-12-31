// Generates inactive, unbound templates. Configure URL and credentials privately.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const folder=path.resolve(__dirname,'../n8n/comercial');fs.mkdirSync(folder,{recursive:true});
const id=name=>{const h=createHash('sha256').update('nexora-commercial-v1:'+name).digest('hex');return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);};
const node=(name,type,version,parameters,position,extra={})=>({id:id(name),name,type:'n8n-nodes-base.'+type,typeVersion:version,parameters,position,...extra});
const condition=expression=>({conditions:{options:{caseSensitive:true,leftValue:'',typeValidation:'strict',version:2},conditions:[{id:id(expression),leftValue:'={{ '+expression+' }}',rightValue:true,operator:{type:'boolean',operation:'true',singleValue:true}}],combinator:'and'},options:{}});
const configCode=String.raw`const config={apiUrl:'',dryRun:false};
const valid=/^https?:\/\/[A-Za-z0-9][A-Za-z0-9._-]*(?::[0-9]{1,5})?\/api\/n8n\/commercial$/.test(config.apiUrl);
if(!valid)return [{json:{ready:false}}];
const raw=$input.first().json.body||{},data=raw.data||{},key=data.key||{},m=data.message||{};
// Keep only the personal-message fields used by the authenticated backend.
// Names, contact lists, media, server URLs, request headers and API keys are dropped.
const message={};
if(typeof m.conversation==='string')message.conversation=m.conversation.slice(0,4001);
else if(typeof m.extendedTextMessage?.text==='string')message.extendedTextMessage={text:m.extendedTextMessage.text.slice(0,4001)};
else if(typeof m.buttonsResponseMessage?.selectedButtonId==='string')message.buttonsResponseMessage={selectedButtonId:m.buttonsResponseMessage.selectedButtonId.slice(0,4001)};
else if(typeof m.listResponseMessage?.singleSelectReply?.selectedRowId==='string')message.listResponseMessage={singleSelectReply:{selectedRowId:m.listResponseMessage.singleSelectReply.selectedRowId.slice(0,4001)}};
const payload={event:raw.event,instance:raw.instance,data:{key:{id:key.id,fromMe:key.fromMe,remoteJid:key.remoteJid,remoteJidAlt:key.remoteJidAlt},messageTimestamp:data.messageTimestamp,message}};
return [{json:{ready:true,api_url:config.apiUrl,request:{action:'receive',defer:true,dry_run:config.dryRun,payload}}}];`;
const api=(name,body,position)=>node(name,'httpRequest',4.2,{method:'POST',url:'={{ $("[CONFIG] Entrada segura").first(0).json.api_url }}',authentication:'genericCredentialType',genericAuthType:'httpHeaderAuth',sendBody:true,specifyBody:'json',jsonBody:body,options:{timeout:65000}},position,{retryOnFail:false});
const intake='={{ $("[CONFIG] Entrada segura").first(0).json.request }}';
const nodes=[
 node('[EVOLUTION] Receber comercial','webhook',2.1,{httpMethod:'POST',path:'nexora-comercial-v1',authentication:'headerAuth',responseMode:'responseNode',options:{}},[0,0],{webhookId:id('commercial-webhook')}),
 node('[CONFIG] Entrada segura','code',2,{jsCode:configCode},[240,0]),
 node('[IF] Configurado?','if',2.2,condition('$json.ready === true'),[480,0]),
 api('[API] Gravar entrada',intake,[720,0]),
 node('[ACK] Entrada registrada','respondToWebhook',1.5,{respondWith:'json',responseBody:'={{ JSON.stringify({received:true}) }}',options:{responseCode:200}},[960,0]),
 node('[IF] Pronto para processar?','if',2.2,condition('$json.kind === "READY"'),[1200,0]),
 api('[API] Processar entrada','={{ {action:"process_incoming",work:$json.work,dry_run:$("[CONFIG] Entrada segura").first(0).json.request.dry_run} }}',[1440,-120]),
 node('[IF] Aguardar fila?','if',2.2,condition('$json.kind === "WAIT"'),[1440,120]),
 node('[TEMPO] Aguardar vaga','wait',1.1,{resume:'timeInterval',amount:2,unit:'seconds'},[1680,120]),
 api('[API] Reavaliar entrada',intake,[1920,120]),
 node('[RECUSAR] Configuracao ausente','respondToWebhook',1.5,{respondWith:'json',responseBody:'={{ JSON.stringify({received:false,reason:"not_configured"}) }}',options:{responseCode:503}},[720,300])
];
const connections={};const link=(from,to,branch=0)=>{connections[from]??={main:[]};while(connections[from].main.length<=branch)connections[from].main.push([]);connections[from].main[branch].push({node:to,type:'main',index:0});};
link(nodes[0].name,nodes[1].name);link(nodes[1].name,nodes[2].name);link(nodes[2].name,nodes[3].name);link(nodes[2].name,nodes[10].name,1);link(nodes[3].name,nodes[4].name);link(nodes[4].name,nodes[5].name);link(nodes[5].name,nodes[6].name);link(nodes[5].name,nodes[7].name,1);link(nodes[7].name,nodes[8].name);link(nodes[8].name,nodes[9].name);link(nodes[9].name,nodes[5].name);
const settings={executionOrder:'v1',saveDataErrorExecution:'none',saveDataSuccessExecution:'none',saveManualExecutions:false};
fs.writeFileSync(path.join(folder,'receiver-multiempresas.json'),JSON.stringify({name:'NEXORA COMERCIAL - Receptor multiempresas - CONFIGURAR ANTES DE PUBLICAR',active:false,nodes,connections,settings},null,2)+'\n');
const schedulerNodes=[node('[TEMPO] Uma vez por minuto','scheduleTrigger',1.2,{rule:{interval:[{field:'minutes',minutesInterval:1}]}},[0,0]),
 node('[CONFIG] Fila comercial','code',2,{jsCode:"const apiUrl='';const ready=/^https?:\\/\\/[A-Za-z0-9][A-Za-z0-9._-]*(?::[0-9]{1,5})?\\/api\\/n8n\\/commercial$/.test(apiUrl);return [{json:{ready,api_url:apiUrl,request:{action:'tick'}}}];"},[240,0]),
 node('[IF] Fila configurada?','if',2.2,condition('$json.ready === true'),[480,0]),
 node('[API] Processar fila habilitada','httpRequest',4.2,{method:'POST',url:'={{ $json.api_url }}',authentication:'genericCredentialType',genericAuthType:'httpHeaderAuth',sendBody:true,specifyBody:'json',jsonBody:'={{ $json.request }}',options:{timeout:120000}},[720,0],{retryOnFail:false})];
const schedulerConnections={};for(let i=0;i<3;i++)schedulerConnections[schedulerNodes[i].name]={main:[[{node:schedulerNodes[i+1].name,type:'main',index:0}]]};
fs.writeFileSync(path.join(folder,'scheduler-multiempresas.json'),JSON.stringify({name:'NEXORA COMERCIAL - Fila multiempresas - CONFIGURAR ANTES DE PUBLICAR',active:false,nodes:schedulerNodes,connections:schedulerConnections,settings},null,2)+'\n');
console.log(JSON.stringify({status:'INACTIVE_UNBOUND_TEMPLATES_GENERATED',receiver_nodes:nodes.length,scheduler_nodes:schedulerNodes.length,credentials:0}));
