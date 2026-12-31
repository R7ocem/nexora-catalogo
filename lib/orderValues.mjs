const normalized = value => typeof value === 'string'
  ? value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()
  : '';

export function canonicalDeliveryType(value) {
  const result = normalized(value);
  return ['retirada', 'entrega'].includes(result) ? result : null;
}

export function canonicalPaymentMethod(value) {
  const result = normalized(value);
  return ['pix', 'dinheiro', 'cartao'].includes(result) ? result : null;
}

export function deliveryTypeLabel(value) {
  return { retirada: 'Retirada', entrega: 'Entrega' }[canonicalDeliveryType(value)] || 'Recebimento a combinar';
}

export function paymentMethodLabel(value) {
  return { pix: 'Pix', dinheiro: 'Dinheiro', cartao: 'Cartão' }[canonicalPaymentMethod(value)] || 'A conferir';
}
