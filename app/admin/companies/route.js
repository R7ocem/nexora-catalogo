import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { query } from '../../../lib/db';
import { getCurrentUser, hashPassword, isTrustedAdminRequest } from '../../../lib/auth';
import { rotuloCatalogo } from '../../../lib/catalog';
import { documentoValido, emailValido, normalizarDocumento, normalizarEmail, normalizarWhatsapp } from '../../../lib/validation';

const segmentosPermitidos = [
  'alimentacao',
  'festas_decoracao',
  'moda',
  'beleza',
  'saude',
  'educacao',
  'servicos_gerais',
  'automotivo',
  'casa_construcao',
  'tecnologia',
  'outros'
];

const tiposOfertaPermitidos = [
  'produtos',
  'servicos',
  'misto'
];

function texto(valor) {
  return String(valor || '').trim();
}

function normalizarSlug(valor) {
  return texto(valor)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizarInstancia(valor) {
  return texto(valor)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]/g, '');
}

async function salvarRascunhoEmpresa(dados) {
  (await cookies()).set('nexora_company_draft', JSON.stringify(dados), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/admin',
    maxAge: 600
  });
}

async function limparRascunhoEmpresa() {
  (await cookies()).set('nexora_company_draft', '', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/admin',
    maxAge: 0
  });
}

async function redirecionarComErro(erro, dados) {
  await salvarRascunhoEmpresa(dados);
  redirect(`/admin?painel=criar-empresa&erro=${erro}#criar-empresa`);
}

export async function POST(request) {
  if (!isTrustedAdminRequest(request)) {
    redirect('/admin');
  }

  const user = await getCurrentUser();

  if (!user || user.papel !== 'nexora_admin') {
    redirect('/admin');
  }

  const formData = await request.formData();

  const nome = texto(formData.get('nome'));
  const slug = normalizarSlug(formData.get('slug') || nome);
  const instanciaEvolution = normalizarInstancia(formData.get('n8n_instance')) || slug;
  const whatsapp = normalizarWhatsapp(formData.get('whatsapp'));
  const segmento = texto(formData.get('segmento'));
  const tipoOferta = texto(formData.get('tipo_oferta'));
  const proprietarioNome = texto(formData.get('proprietario_nome'));
  const cpfCnpj = normalizarDocumento(formData.get('documento'));
  const endereco = texto(formData.get('endereco'));
  const cidade = texto(formData.get('cidade'));
  const estado = texto(formData.get('estado')).toUpperCase();

  const usuarioNome = texto(formData.get('usuario_nome')) || proprietarioNome;
  const usuarioEmail = normalizarEmail(formData.get('usuario_email'));
  const usuarioSenha = texto(formData.get('usuario_senha'));
  const rascunho = {
    nome,
    slug,
    proprietario_nome: proprietarioNome,
    documento: cpfCnpj,
    endereco,
    cidade,
    estado,
    whatsapp: texto(formData.get('whatsapp')),
    n8n_instance: instanciaEvolution,
    usuario_email: usuarioEmail,
    usuario_senha: usuarioSenha
  };

  if (!nome || !slug || !proprietarioNome || !cpfCnpj || !endereco || !cidade || !estado || !usuarioNome || !usuarioEmail || !usuarioSenha) {
    await redirecionarComErro('empresa', rascunho);
  }

  if (!documentoValido(cpfCnpj)) {
    await redirecionarComErro('documento', rascunho);
  }

  if (!emailValido(usuarioEmail)) {
    await redirecionarComErro('email_invalido', rascunho);
  }

  if (!whatsapp) {
    await redirecionarComErro('whatsapp', rascunho);
  }

  const emailExistente = await query(
    `SELECT id FROM catalogo_usuarios WHERE email = $1 LIMIT 1`,
    [usuarioEmail]
  );

  if (emailExistente.rows.length > 0) {
    await redirecionarComErro('email', rascunho);
  }

  const slugExistente = await query(
    `SELECT id FROM catalogo_empresas WHERE slug = $1 LIMIT 1`,
    [slug]
  );

  if (slugExistente.rows.length > 0) {
    await redirecionarComErro('slug', rascunho);
  }

  const instanciaExistente = await query(
    `SELECT id
     FROM catalogo_empresas
     WHERE LOWER(COALESCE(n8n_instance, '')) = $1 OR slug = $1
     LIMIT 1`,
    [instanciaEvolution]
  );

  if (instanciaExistente.rows.length > 0) {
    await redirecionarComErro('instancia', rascunho);
  }

  const segmentoFinal = segmentosPermitidos.includes(segmento)
    ? segmento
    : 'outros';

  const tipoOfertaFinal = tiposOfertaPermitidos.includes(tipoOferta)
    ? tipoOferta
    : 'produtos';

  const empresaResult = await query(
    `INSERT INTO catalogo_empresas (
       nome,
       slug,
       whatsapp,
       email_empresa,
       proprietario_nome,
       cpf_cnpj,
       endereco,
       cidade,
       estado,
       segmento,
       tipo_oferta,
       titulo_publico,
       subtitulo_publico,
       n8n_instance,
       tema_cor,
       tema_cor_secundaria,
       usar_gradiente,
       horario_funcionamento,
       opcoes_pedido,
       ativo,
       bloqueado
     )
     VALUES (
       $1,
       $2,
       $3,
       $6,
       $8,
       $9,
       $10,
       $11,
       $12,
       $4,
       $5,
       $1,
       $7,
       $13,
       '#0f766e',
       '#14b8a6',
       true,
       '{}'::jsonb,
       '{"retirada":true,"entrega":true,"pix":true,"dinheiro":true,"cartao":true}'::jsonb,
       true,
       false
     )
     RETURNING id, slug`,
    [
      nome,
      slug,
      whatsapp,
      segmentoFinal,
      tipoOfertaFinal,
      usuarioEmail,
      rotuloCatalogo(segmentoFinal),
      proprietarioNome,
      cpfCnpj,
      endereco,
      cidade,
      estado,
      instanciaEvolution
    ]
  );

  const empresa = empresaResult.rows[0];
  const senhaHash = hashPassword(usuarioSenha);

  await query(
    `INSERT INTO catalogo_usuarios (
       empresa_id,
       nome,
       email,
       senha_hash,
       papel,
       ativo
     )
     VALUES ($1, $2, $3, $4, 'empresa_admin', true)
     ON CONFLICT (email) DO NOTHING`,
    [empresa.id, usuarioNome, usuarioEmail, senhaHash]
  );

  await limparRascunhoEmpresa();
  redirect(`/admin?slug=${empresa.slug}&painel=empresa#empresa`);
}
