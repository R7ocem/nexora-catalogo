// Todos os identificadores fornecidos precisam apontar para a mesma empresa.
// Alias antigo sem hifen continua aceito somente quando resolve sem ambiguidade.
export function normalizarIdentidade(value) {
  const n = String(value ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (n && !/^[a-z0-9_-]{1,100}$/.test(n)) throw new Error('invalid_business_identifier');
  return n;
}
const flex = value => value.replace(/[-_]/g, '');
export function resolverEmpresa(rows, selectors) {
  const resolved = [];
  for (const key of ['slug','company','instance']) {
    const value = normalizarIdentidade(selectors[key]);
    if (!value) continue;
    const fields = key === 'slug' ? ['slug'] : key === 'instance' ? ['n8n_instance'] : ['slug','n8n_instance'];
    const exact = rows.filter(row => fields.some(field => normalizarIdentidade(row[field]) === value));
    const matching = exact.length ? exact : rows.filter(row => fields.some(field => flex(normalizarIdentidade(row[field])) === flex(value)));
    const ids = new Map(matching.map(row => [String(row.id),row]));
    if (!ids.size) return { ok:false,status:404,error:'business_not_found' };
    if (ids.size !== 1) return { ok:false,status:409,error:'ambiguous_business_identifier' };
    resolved.push(ids.values().next().value);
  }
  if (!resolved.length) return { ok:false,status:400,error:'missing_slug_company_or_instance' };
  if (new Set(resolved.map(row=>String(row.id))).size !== 1) return { ok:false,status:409,error:'business_identifier_mismatch' };
  return { ok:true,empresa:resolved[0] };
}
