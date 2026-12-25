import { redirect } from 'next/navigation';
import { query } from '../../../lib/db';
import { getCurrentUser } from '../../../lib/auth';
import { money } from '../../../lib/format';
export const dynamic = 'force-dynamic';
const labels={novo:'Aguardando primeiro retorno',em_atendimento:'Em atendimento',sem_venda:'Encerrado sem venda',venda_registrada:'Venda registrada pela loja'};
export default async function Orcamentos({searchParams}){
 searchParams=await searchParams;
 const user=await getCurrentUser();if(!user)redirect('/admin');
 const company=(await query("SELECT id,slug,nome FROM catalogo_empresas WHERE slug=$1 AND ativo AND NOT coalesce(bloqueado,false) AND ($2='nexora_admin' OR id=$3)",[String(searchParams?.slug||''),user.papel,user.empresa_id])).rows[0];
 if(!company)redirect('/admin');
 const quotes=(await query('SELECT * FROM solicitacoes_orcamento WHERE empresa_id=$1 ORDER BY criado_em DESC,id DESC LIMIT 200',[company.id])).rows;
 return <main className="shell admin-shell">
  <section className="panel"><a href={`/admin?slug=${company.slug}`}>Voltar ao painel</a><h1>Orçamentos — {company.nome}</h1>
   <p>Informe o resultado da negociação. O silêncio do cliente não encerra o orçamento automaticamente.</p>
   {searchParams?.erro?<p role="alert">Não foi possível registrar. Confira o valor e a justificativa. Para corrigir um resultado encerrado, reabra o atendimento primeiro.</p>:null}
   <p>Primeiro retorno: lembretes para a loja a cada 5 minutos. Durante o atendimento, o bot fica em silêncio por 120 minutos após cada resposta humana. A recuperação de uma negociação encerrada sem venda acontece após 24 horas.</p>
  </section>
  {quotes.length===0?<section className="panel"><p>Nenhum orçamento encontrado.</p></section>:quotes.map(q=><section className="panel" key={q.id}>
   <h2>{q.cliente} — {labels[q.status]||q.status}</h2><p>{q.referencia||`Orçamento ${q.id}`}</p>
   <p>{q.valor_minimo==null?'Valor a definir com a equipe':`Mínimo informado: ${money(q.valor_minimo)} — sujeito à confirmação da equipe`}</p>
   <ul>{(Array.isArray(q.itens)?q.itens:[]).map((i,n)=><li key={n}>{i.quantidade}x {i.nome_produto||i.produto||'Item'} {Object.entries(i.variacoes_escolhidas||{}).map(([k,v])=>`${k}: ${v}`).join(', ')}</li>)}</ul>
   {q.observacao?<p>{q.observacao}</p>:null}
   {/^55\d{10,11}$/.test(q.telefone||'')?<p><a href={`https://wa.me/${q.telefone}`} target="_blank" rel="noreferrer">Conversar com o cliente no WhatsApp</a></p>:null}
   {q.silencio_ate?<p>Silêncio do bot até {new Date(q.silencio_ate).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}.</p>:null}
   {q.resultado_por?<p>Resultado registrado por operador {q.resultado_por}: {q.motivo_resultado}. {q.receita_informada!=null?`Recebimento informado pela loja: ${money(q.receita_informada)}.`:''}</p>:null}
   {q.referencia?<form action="/admin/orcamentos/status" method="post" className="form-grid">
    <input type="hidden" name="empresa_id" value={company.id}/><input type="hidden" name="referencia" value={q.referencia}/>
    <label>Resultado<select name="resultado" required defaultValue="retomar"><option value="retomar">Iniciar ou reabrir atendimento</option><option value="sem_venda">Encerrado sem venda</option><option value="venda_registrada">Venda com recebimento confirmado pela loja</option></select></label>
    <label>Valor recebido (somente para venda)<input name="valor" type="number" step="0.01" min="0.01" placeholder="0,00"/></label>
    <label>Justificativa ou comprovante do resultado<input name="motivo" required minLength={3} maxLength={2000}/></label>
    <button type="submit">Registrar atendimento</button>
   </form>:<p>Registro anterior à integração. Acompanhe este orçamento pela loja.</p>}
  </section>)}
 </main>;
}
