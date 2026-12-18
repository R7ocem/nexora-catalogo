# Candidato Savore e Viva Festas

Este candidato ainda exige homologação integrada e migrações antes da produção.

## Comportamento

- Slug, empresa e instância precisam identificar a mesma empresa. Identificadores conflitantes ou ambíguos são recusados.
- Checkout usa produtos, preços, variações, estoque e numeração da empresa selecionada. Uma chave já usada por outro cliente não expõe o pedido dele.
- Qualquer item sem preço fixo transforma o carrinho em solicitação de orçamento. O mínimo é calculado pelo servidor, pode ser parcial e não confirma venda nem reserva estoque.
- Cada combinação de produto, número, cor e tamanho ocupa uma linha própria, com preço e saldo próprios. Continuar comprando restaura a posição anterior do catálogo.
- O painel de Orçamentos mostra as solicitações e registra atendimento, encerramento sem venda e recebimento informado pela loja. Um recebimento informado não equivale a conciliação bancária automática.

## Atendimento e mensagens

Migrações `019_catalog_quote_checkout.sql` e `020_quote_attendance_outbox.sql` devem ser aplicadas nessa ordem, após backup e conferência do banco. Elas não enviam WhatsApp. As tabelas base da migração 016 já precisam existir; não reaplicar atualizações antigas de numeração sobre empresas em operação.

Novos orçamentos geram uma confirmação ao cliente e um aviso para a loja na fila durável. O envio começa desabilitado por empresa (`nexora_commercial_settings.sends_enabled=false`). Os parâmetros definidos são lembretes da loja a cada 5 minutos até o primeiro atendimento, silêncio do bot por 120 minutos após cada resposta humana e uma recuperação 24 horas depois do registro explícito de encerramento sem venda.

O endpoint `POST /api/n8n/commercial` exige uma credencial de escrita separada, no header `x-nexora-commercial-secret`, comparada com `NEXORA_COMMERCIAL_WEBHOOK_SECRET` (mínimo 32 caracteres). O token de leitura do catálogo não o autoriza.

- Evento Evolution autenticado `messages.upsert`: resolve a empresa pela instância cadastrada e observa somente mensagens pessoais `fromMe=true`. Grupos e LIDs sem PN alternativo associado no evento são ignorados. MIDs automáticos registrados na outbox não iniciam atendimento humano. Saída de origem incerta pausa o bot e exige revisão.
- `{ "action": "policy", "instance": "instancia_cadastrada", "customer_phone": "telefone" }`: consultar antes de qualquer resposta automática. Respeitar `bot_enabled=false`. O fim do silêncio não classifica a negociação como perdida.
- `{ "action": "tick" }`: chamar pelo agendador a cada minuto. Somente empresas explicitamente habilitadas são processadas; os lembretes continuam respeitando o intervalo de cinco minutos.

O dispatcher usa `EVOLUTION_API_URL` e `EVOLUTION_API_KEY` do servidor e a instância da empresa no banco. Reserva a mensagem em transação antes do HTTP, confere conexão e revalida atendimento antes do POST. Aceite exige MID, `fromMe` e destinatário corretos. Timeout, queda do worker ou confirmação incerta ficam em `REVIEW`, sem retry automático. `ACCEPTED` significa aceite pela API; a entrega precisa de ACK ou confirmação do destinatário.

Todas as outras saídas automáticas do sistema precisam integrar o mesmo registro de MIDs e consultar a política humana. O export legado de recuperação de carrinho não deve ser ativado em paralelo, pois não possui essas proteções. Ele foi despublicado em 16/12 após preservar uma cópia de retorno; a recuperação comercial nova permanece desabilitada.

O receptor comum recebeu entrada Evolution real da Viva Festas em homologação. Respostas humanas reais renovaram a pausa de 120 minutos e a mensagem posterior do cliente foi silenciada antes do Guard, sem afetar a Savore. Isso valida esse percurso na Viva; o perfil Savore ainda precisa da mesma conferência com seus participantes. Respostas de menu e pedido continuam simuladas.

O controle antigo de conversa pode continuar em HUMAN mesmo quando a política comercial volta a BOT. A migração `021_commercial_guard_timeout.sql` acrescenta `nexora_guard_enter_commercial(jsonb,text)` para reconciliar somente uma pausa comercial documentada e vencida. Ela requer as tabelas e funções do Guard já instalado; não substitui nem reaplica sua migração base. O wrapper preserva bloqueios manuais, pedidos mais recentes de atendimento e trabalho com resultado incerto. Pedidos, itens, valores, estoque e resultado da negociação não são alterados.

O receptor precisa chamar esse wrapper tanto na primeira decisão quanto na reavaliação após espera. Se a equipe responder durante a espera, somente a mensagem ainda QUEUED, sem proprietário, é marcada como ignorada; execuções PROCESSING e REVIEW permanecem protegidas. Depois do prazo, uma mensagem ainda na própria fila pode retomar sem ficar presa por causa de si mesma. A instalação do SQL isolada não substitui essa ligação no n8n. O término do silêncio não registra perda ou venda.

## Verificação e implantação

Para o clone `nexora_multiempresas_homologacao`, usar `Dockerfile.homologacao`, nunca o startup direto de produção. O preflight exige identidade do banco, Guard, migrações de orçamento, as duas empresas ativas, participantes de teste distintos e envios comerciais desabilitados. Recusa chave Evolution de envio. O contexto e os catálogos substituem destinos comerciais pelos participantes de teste, ocultam Pix e identificam o ambiente; o checkout aceita somente o cliente de teste configurado. Não executa migrações automaticamente.

`npm test` usa um PostgreSQL embarcado com dados fictícios e HTTP injetado. Não acessa banco de produção nem envia mensagens reais. O workflow do GitHub compila e inicia a imagem Linux com banco fictício inacessível, verificando login e recusa de rotas sem credencial. O lockfile validado foi incorporado ao commit e a imagem base Node24 foi fixada por digest; a instalação usa `npm ci`.

A base Next.js 14.2.23 foi substituída no candidato por Next.js 16.5.0 e React 19.3.1; cookies, parâmetros e sessões usam as APIs assíncronas. Referências oficiais: [boletim que inclui toda a linha 14](https://vercel.com/changelog/next-js-may-2026-security-release), [Next.js 16.5.0](https://github.com/vercel/next.js/releases/tag/v16.5.0), [React 19.3.1](https://github.com/react/react/releases/tag/v19.3.1).

Antes de liberar: conferir o build Linux do commit exato, testar o painel e checkout no navegador em clone, ligar o receptor n8n comum sem recriar pedidos do checkout, validar as duas empresas com seus dispositivos e operadores, conferir backup externo e restauração, e preparar troca de versão com rollback. Habilitar envios somente depois da conferência concreta dos destinatários, instâncias e textos.
