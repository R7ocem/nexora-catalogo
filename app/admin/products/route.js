import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { redirect } from 'next/navigation';
import { query } from '../../../lib/db';
import { getCurrentUser, isTrustedAdminRequest } from '../../../lib/auth';

export const runtime = 'nodejs';

const s3 = new S3Client({
  region: 'auto',
  endpoint: process.env.R2_ENDPOINT,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
  }
});

const tiposItemPermitidos = [
  'produto',
  'servico',
  'pacote'
];

const tiposPrecoPermitidos = [
  'fixo',
  'a_partir_de',
  'sob_consulta'
];

function limparNomeArquivo(nome) {
  return String(nome || 'arquivo')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function keyDoR2PelaUrl(url) {
  const publicUrl = process.env.R2_PUBLIC_URL;

  if (!url || !publicUrl || !url.startsWith(publicUrl)) {
    return null;
  }

  return url.slice(publicUrl.length + 1);
}

async function excluirFotoDoR2(url) {
  const key = keyDoR2PelaUrl(url);

  if (!key) return;

  try {
    await s3.send(
      new DeleteObjectCommand({
        Bucket: process.env.R2_BUCKET,
        Key: key
      })
    );
  } catch (error) {
    console.error('Erro ao excluir foto do R2:', error);
  }
}

async function enviarFotoParaR2(file, empresaId) {
  if (!file || typeof file === 'string' || file.size === 0) return null;

  if (!file.type.startsWith('image/')) {
    throw new Error('invalid_file_type');
  }

  if (file.size > 5 * 1024 * 1024) {
    throw new Error('file_too_large');
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const nomeLimpo = limparNomeArquivo(file.name);
  const key = `empresas/${empresaId}/${Date.now()}-${nomeLimpo}`;

  await s3.send(
    new PutObjectCommand({
      Bucket: process.env.R2_BUCKET,
      Key: key,
      Body: bytes,
      ContentType: file.type
    })
  );

  return `${process.env.R2_PUBLIC_URL}/${key}`;
}

function texto(valor) {
  return String(valor || '').trim();
}

function numero(valor) {
  const normalizado = String(valor || '')
    .replace(',', '.')
    .replace(/[^\d.]/g, '');

  const numeroFinal = Number(normalizado);

  return Number.isFinite(numeroFinal) ? numeroFinal : 0;
}

function inteiroNaoNegativo(valor) {
  return Math.max(0, Math.floor(numero(valor)));
}

function normalizarChave(valor) {
  return texto(valor)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_ -]/g, '')
    .replace(/\s+/g, '_');
}

function numeroOpcional(valor) {
  const conteudo = texto(valor);
  if (!conteudo) return null;

  const numeroFinal = numero(conteudo);
  return Number.isFinite(numeroFinal) ? numeroFinal : null;
}

function parseParChaveValor(segmento) {
  const conteudo = String(segmento || '');
  const separador = conteudo.search(/[:=]/);
  if (separador < 0) return null;

  return {
    chave: texto(conteudo.slice(0, separador)),
    valor: texto(conteudo.slice(separador + 1))
  };
}

function variacoesDoTexto(valor) {
  const grupos = [];
  const combinacoes = [];

  for (const linha of texto(valor).split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
    const ehCombinacao = /^combina[cç][aã]o\s*:/i.test(linha);

    if (ehCombinacao) {
      const conteudo = linha.replace(/^combina[cç][aã]o\s*:/i, '');
      const partes = conteudo.split(';').map((item) => item.trim()).filter(Boolean);
      const escolhas = {};
      let sku = '';
      let preco = null;
      let estoque = null;
      let imagemUrl='';
      let titulo='';

      for (const parte of partes) {
        const par = parseParChaveValor(parte);
        if (!par) continue;

        const chaveNormalizada = normalizarChave(par.chave);

        if (['preco', 'preco_unitario', 'valor'].includes(chaveNormalizada)) {
          preco = numeroOpcional(par.valor);
        } else if (['estoque', 'stock', 'stock_quantity', 'quantidade'].includes(chaveNormalizada)) {
          estoque = inteiroNaoNegativo(par.valor);
        } else if (['imagem_url','foto_url'].includes(chaveNormalizada)) {
          try{const url=new URL(par.valor);if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password)imagemUrl=url.href;}catch{}
        } else if (['titulo_variacao','nome_variacao'].includes(chaveNormalizada)) {
          titulo=String(par.valor||'').trim().slice(0,200);
        } else if (sku === '' && ['sku', 'codigo'].includes(chaveNormalizada)) {
          sku = par.valor;
        } else if (par.valor) {
          escolhas[par.chave] = par.valor;
        }
      }

      if (Object.keys(escolhas).length > 0) {
        combinacoes.push({
          escolhas,
          sku: sku || null,
          preco,
          stock_quantity: estoque,
          ...(imagemUrl?{imagem_url:imagemUrl}:{}),
          ...(titulo?{titulo}:{})
        });
      }

      continue;
    }

    const [nomeRaw, ...valoresRaw] = linha.split(':');
    const nome = texto(nomeRaw);
    const valores = valoresRaw
      .join(':')
      .split(',')
      .map((opcao) => texto(opcao))
      .filter(Boolean);

    if (nome && valores.length > 0) {
      grupos.push({ nome, valores });
    }
  }

  if (combinacoes.length > 0) {
    for (const combinacao of combinacoes) {
      for (const [nome, valor] of Object.entries(combinacao.escolhas)) {
        let grupo = grupos.find((item) => item.nome === nome);

        if (!grupo) {
          grupo = { nome, valores: [] };
          grupos.push(grupo);
        }

        if (valor && !grupo.valores.includes(valor)) {
          grupo.valores.push(valor);
        }
      }
    }

    return [
      ...grupos,
      {
        tipo: 'combinacoes',
        combinacoes
      }
    ];
  }

  return grupos;
}

export async function POST(request) {
  try {
    if (!isTrustedAdminRequest(request)) {
      redirect('/admin');
    }

    const user = await getCurrentUser();

    if (!user) {
      redirect('/admin');
    }

    const formData = await request.formData();

    const produtoId = Number(formData.get('produto_id'));
    const empresaId = Number(formData.get('empresa_id'));
    const aposSalvar = texto(formData.get('apos_salvar'));

  const codigo = texto(formData.get('codigo'))
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_ -]/g, '')
    .replace(/\s+/g, '_');

  const nome = texto(formData.get('nome'));

  if (!empresaId || !codigo || !nome) {
    redirect('/admin');
  }

  if (user.papel !== 'nexora_admin' && user.empresa_id !== empresaId) {
    redirect('/admin');
  }

  const empresa = await query(
    `SELECT id, slug
     FROM catalogo_empresas
     WHERE id = $1
     LIMIT 1`,
    [empresaId]
  );

  const empresaAtual = empresa.rows[0];

  if (!empresaAtual) {
    redirect('/admin');
  }

  const categoriaIdRaw = texto(formData.get('categoria_id'));
  let categoriaId = categoriaIdRaw ? Number(categoriaIdRaw) : null;

  if (categoriaId) {
    const categoria = await query(
      `SELECT id
       FROM catalogo_categorias
       WHERE id = $1
         AND empresa_id = $2
       LIMIT 1`,
      [categoriaId, empresaId]
    );

    if (!categoria.rows[0]) {
      categoriaId = null;
    }
  }

  const tipoItemRaw = texto(formData.get('tipo_item'));
  const tipoPrecoRaw = texto(formData.get('tipo_preco'));
  const tipoItem = tiposItemPermitidos.includes(tipoItemRaw) ? tipoItemRaw : 'produto';
  const tipoPreco = tiposPrecoPermitidos.includes(tipoPrecoRaw) ? tipoPrecoRaw : 'fixo';
  const preco = tipoPreco === 'sob_consulta' ? 0 : numero(formData.get('preco'));

    if (tipoPreco !== 'sob_consulta' && preco <= 0) {
      const painelErro = produtoId ? 'itens' : 'novo-item';
      redirect(`/admin?slug=${empresaAtual.slug}&painel=${painelErro}&erro=preco#${painelErro}`);
    }

  const descricao = texto(formData.get('descricao'));
  const variacoes = variacoesDoTexto(formData.get('variacoes_texto'));
  const freteTexto = texto(formData.get('frete_texto'));
  const trackStock = formData.get('track_stock') === 'on';
  const stockQuantity = inteiroNaoNegativo(formData.get('stock_quantity'));
  const minStock = inteiroNaoNegativo(formData.get('min_stock'));
  const replenishmentDays = Math.max(1, inteiroNaoNegativo(formData.get('replenishment_days')) || 7);
  const safetyDays = inteiroNaoNegativo(formData.get('safety_days'));
  const autoCalculateMinStock = formData.get('auto_calculate_min_stock') === 'on';
  const showWhenOutOfStock = formData.get('show_when_out_of_stock') === 'on';
  const isAvailable = formData.get('is_available') !== 'off';
  const apelidosDigitados = texto(formData.get('apelidos'));
  const apelidos = apelidosDigitados || nome;
  const ativo = formData.get('ativo') === 'on';
  const destaque = formData.get('destaque') === 'on';
  const destaqueOrdem = Math.min(6, Math.max(0, Math.round(numero(formData.get('destaque_ordem')))));

  let imagemUrl = texto(formData.get('imagem_url'));
  const imagemAnterior = imagemUrl;
  const removerImagem = formData.get('remover_imagem') === '1';
  const foto = formData.get('foto');

  if (removerImagem) {
    imagemUrl = '';

    if (imagemAnterior) {
      await excluirFotoDoR2(imagemAnterior);
    }
  } else {
    const fotoUrl = await enviarFotoParaR2(foto, empresaId);

    if (fotoUrl) {
      imagemUrl = fotoUrl;

      if (imagemAnterior) {
        await excluirFotoDoR2(imagemAnterior);
      }
    }
  }

    let produtoFinalId = produtoId;

    if (produtoId) {
    await query(
      `UPDATE catalogo_produtos
       SET
         codigo = $3,
         nome = $4,
         categoria_id = $5,
         preco = $6,
         tipo_item = $7,
         tipo_preco = $8,
         imagem_url = $9,
         descricao = $10,
         apelidos = $11,
         ativo = $12,
         destaque = $13,
         destaque_ordem = $14,
         variacoes = $15::jsonb,
         frete_texto = $16,
         stock_quantity = $17,
         min_stock = $18,
         track_stock = $19,
         show_when_out_of_stock = $20,
         is_available = $21,
         replenishment_days = $22,
         safety_days = $23,
         auto_calculate_min_stock = $24
       WHERE id = $1
         AND empresa_id = $2`,
      [
        produtoId,
        empresaId,
        codigo,
        nome,
        categoriaId,
        preco,
        tipoItem,
        tipoPreco,
        imagemUrl,
        descricao,
        apelidos,
        ativo,
        destaque,
        destaqueOrdem,
        JSON.stringify(variacoes),
        freteTexto,
        stockQuantity,
        minStock,
        trackStock,
        showWhenOutOfStock,
        isAvailable,
        replenishmentDays,
        safetyDays,
        autoCalculateMinStock
      ]
    );
    } else {
      const produtoCriado = await query(
      `INSERT INTO catalogo_produtos (
         empresa_id,
         categoria_id,
         codigo,
         nome,
         descricao,
         preco,
         tipo_item,
         tipo_preco,
         imagem_url,
         apelidos,
         ativo,
         destaque,
         destaque_ordem,
         variacoes,
         frete_texto,
         stock_quantity,
         min_stock,
         track_stock,
         show_when_out_of_stock,
         is_available,
         replenishment_days,
         safety_days,
         auto_calculate_min_stock
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, $16, $17, $18, $19, $20, $21, $22, $23)
       RETURNING id`,
      [
        empresaId,
        categoriaId,
        codigo,
        nome,
        descricao,
        preco,
        tipoItem,
        tipoPreco,
        imagemUrl,
        apelidos,
        ativo,
        destaque,
        destaqueOrdem,
        JSON.stringify(variacoes),
        freteTexto,
        stockQuantity,
        minStock,
        trackStock,
        showWhenOutOfStock,
        isAvailable,
        replenishmentDays,
        safetyDays,
        autoCalculateMinStock
      ]
      );

      produtoFinalId = produtoCriado.rows[0]?.id;
    }

    if (!produtoId && aposSalvar !== 'visualizar') {
      redirect(`/admin?slug=${empresaAtual.slug}&painel=novo-item&produto=salvo#novo-item`);
    }

    const ancora = produtoFinalId ? `produto-${produtoFinalId}` : 'itens';
    redirect(`/admin?slug=${empresaAtual.slug}&painel=itens&produto=salvo#${ancora}`);
  } catch (error) {
    if (error?.digest?.startsWith?.('NEXT_REDIRECT')) {
      throw error;
    }

    console.error('Erro ao salvar produto:', error);
    redirect('/admin?painel=novo-item&erro=produto#novo-item');
  }
}
