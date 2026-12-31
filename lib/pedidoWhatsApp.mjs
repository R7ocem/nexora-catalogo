import {deliveryTypeLabel,paymentMethodLabel} from './orderValues.mjs';

function numeroFinito(valor) {
  if (valor === null || valor === undefined || valor === '' || typeof valor === 'boolean') return null;
  const numero = Number(valor);
  return Number.isFinite(numero) && numero >= 0 ? numero : null;
}

function moeda(valor) {
  return `R$ ${valor.toFixed(2).replace('.', ',')}`;
}

function escolhasVariacoes(valor) {
  if (typeof valor === 'string') {
    try { valor = JSON.parse(valor); } catch { return {}; }
  }
  return valor && typeof valor === 'object' && !Array.isArray(valor) ? valor : {};
}

export function mensagemPedidoConfirmado(empresa, pedido) {
  const referencia = String(pedido?.pedido_id || '').trim();
  const itens = Array.isArray(pedido?.itens) ? pedido.itens : [];
  const total = numeroFinito(pedido?.total);
  if (!empresa?.slug || pedido?.company !== empresa.slug || !/^CAT-[A-Za-z0-9-]{8,100}$/.test(referencia)
      || total === null || !itens.length) {
    throw new Error('Pedido registrado com dados incompletos. Consulte a loja antes de tentar novamente.');
  }
  const linhas = itens.map((item) => {
    const quantidade = Number(item.quantidade);
    const subtotal = numeroFinito(item.subtotal);
    const nome = String(item.nome_produto || item.nome || item.produto || '').trim();
    if (!Number.isInteger(quantidade) || quantidade <= 0 || subtotal === null || !nome) {
      throw new Error('Pedido registrado com itens incompletos. Consulte a loja.');
    }
    const variacoes = Object.entries(escolhasVariacoes(item.variacoes_escolhidas))
      .filter(([, valor]) => typeof valor === 'string' && valor.trim())
      .map(([grupo, valor]) => `${grupo}: ${valor}`).join(', ');
    return `${quantidade}x ${nome}${variacoes ? ` (${variacoes})` : ''} - ${moeda(subtotal)}`;
  });
  const numero = Number(pedido.numero_sequencial || pedido.numero_dia);
  return [
    `Olá! Vim pelo catálogo da ${empresa.titulo_publico || empresa.nome || empresa.slug}.`,
    `Pedido NEXORA: ${referencia}`,
    Number.isInteger(numero) && numero > 0 ? `Pedido #${numero}` : null,
    '', 'Meu pedido:', ...linhas, '',
    pedido.entrega_retirada ? `Forma de recebimento: ${deliveryTypeLabel(pedido.entrega_retirada)}` : null,
    pedido.pagamento ? `Pagamento: ${paymentMethodLabel(pedido.pagamento)}` : null,
    `Total confirmado no catálogo: ${moeda(total)}`
  ].filter(linha => linha !== null).join('\n');
}

export function urlPedidoConfirmado(whatsapp, empresa, pedido) {
  let numero = String(whatsapp || '').replace(/\D/g, '');
  if (/^\d{10,11}$/.test(numero)) numero = `55${numero}`;
  if (!/^\d{10,15}$/.test(numero)) throw new Error('WhatsApp da loja não configurado.');
  return `https://wa.me/${numero}?text=${encodeURIComponent(mensagemPedidoConfirmado(empresa, pedido))}`;
}

export function mensagemOrcamentoSolicitado(empresa, quote) {
  if(quote?.company!==empresa?.slug||!/^ORC-[A-Za-z0-9-]{8,100}$/.test(quote?.referencia||'')||!Array.isArray(quote.itens)||!quote.itens.length) {
    throw new Error('Solicitacao incompleta. Consulte a loja.');
  }
  const linhas=quote.itens.map(item=>{
    if(!Number.isSafeInteger(item.quantidade)||item.quantidade<1||!item.nome_produto)throw new Error('Solicitacao com item incompleto.');
    const details=Object.entries(escolhasVariacoes(item.variacoes_escolhidas)).map(([key,value])=>`${key}: ${value}`).join(', ');
    const min=numeroFinito(item.subtotal_minimo);
    return `${item.quantidade}x ${item.nome_produto}${details?` (${details})`:''} - ${min===null?'sob consulta':`minimo ${moeda(min)}`}`;
  });
  const min=numeroFinito(quote.valor_minimo);
  return [
    `Ola! Gostaria de um orcamento na ${empresa.titulo_publico||empresa.nome||empresa.slug}.`,
    `Orcamento NEXORA: ${quote.referencia}`,'',...linhas,'',
    min===null?'Valor a definir pela equipe.':`${quote.minimo_parcial?'Minimo parcial informado':'Valor minimo informado'}: ${moeda(min)}`,
    'Valor final e disponibilidade dependem da confirmacao da equipe.'
  ].join('\n');
}

export function urlOrcamentoSolicitado(whatsapp,empresa,quote) {
  let number=String(whatsapp||'').replace(/\D/g,'');
  if(/^\d{10,11}$/.test(number))number='55'+number;
  if(!/^\d{10,15}$/.test(number))throw new Error('WhatsApp da loja nao configurado.');
  return `https://wa.me/${number}?text=${encodeURIComponent(mensagemOrcamentoSolicitado(empresa,quote))}`;
}
