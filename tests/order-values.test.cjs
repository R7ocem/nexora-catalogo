const assert=require('node:assert/strict');
(async()=>{
 const values=await import('../lib/orderValues.mjs');
 for(const value of ['Entrega',' entrega ','ENTREGA'])assert.equal(values.canonicalDeliveryType(value),'entrega');
 for(const value of ['Retirada',' retirada ','RETIRADA'])assert.equal(values.canonicalDeliveryType(value),'retirada');
 for(const [value,expected] of [['Pix','pix'],[' DINHEIRO ','dinheiro'],['Cartão','cartao'],['cartao','cartao'],[' CARTÃO ','cartao']])assert.equal(values.canonicalPaymentMethod(value),expected);
 for(const value of [null,undefined,{},true,'','teletransporte','Retirada expressa'])assert.equal(values.canonicalDeliveryType(value),null);
 for(const value of [null,undefined,{},true,'','cheque','pix-ou-dinheiro'])assert.equal(values.canonicalPaymentMethod(value),null);
 assert.equal(values.deliveryTypeLabel(' Entrega '),'Entrega');
 assert.equal(values.deliveryTypeLabel(null),'Recebimento a combinar');
 assert.equal(values.paymentMethodLabel('cartao'),'Cartão');
 const {mensagemPedidoConfirmado}=await import('../lib/pedidoWhatsApp.mjs');
 const message=mensagemPedidoConfirmado({slug:'savore',nome:'Savore'},{company:'savore',pedido_id:'CAT-TESTE-12345678',total:12,entrega_retirada:'entrega',pagamento:'cartao',itens:[{nome_produto:'Brownie',quantidade:1,subtotal:12}]});
 assert(message.includes('Forma de recebimento: Entrega'));
 assert(message.includes('Pagamento: Cartão'));
 console.log('PASS: browser labels, canonical values, legacy labels and WhatsApp presentation');
})().catch(e=>{console.error(e);process.exitCode=1;});
