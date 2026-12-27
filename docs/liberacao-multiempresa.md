# Candidato Savore e Viva Festas

Este candidato ainda exige homologação integrada e migrações antes da produção.

## Comportamento

- Slug, empresa e instância precisam identificar a mesma empresa. Identificadores conflitantes ou ambíguos são recusados.
- Checkout usa produtos, preços, variações, estoque e numeração da empresa selecionada. Uma chave já usada por outro cliente não expõe o pedido dele.
- Qualquer item sem preço fixo transforma o carrinho em solicitação de orçamento. O mínimo é calculado pelo servidor, pode ser parcial e não confirma venda nem reserva estoque.
- Cada combinação de produto, número, cor e tamanho ocupa uma linha própria, com preço e saldo próprios. Continuar comprando restaura a posição anterior do catálogo.
- Uma combinação com controle de estoque e saldo ainda não informado não usa o saldo geral do produto. O cliente pode consultar o preço das opções, mas a compra fica indisponível até o saldo da combinação ser cadastrado. O servidor também recusa essa compra e um orçamento misto que dependa dela, sem criar pedido, solicitação, aviso ou movimentação de estoque. Produtos sem matriz e produtos sem controle de estoque mantêm suas regras.
- O painel de Orçamentos mostra as solicitações e registra atendimento, encerramento sem venda e recebimento informado pela loja. Um recebimento informado não equivale a conciliação bancária automática.

## Atendimento e mensagens

Migrações `019_catalog_quote_checkout.sql` e `020_quote_attendance_outbox.sql` devem ser aplicadas nessa ordem, após backup e conferência do banco. Elas não enviam WhatsApp. As tabelas base da migração 016 já precisam existir; não reaplicar atualizações antigas de numeração sobre empresas em operação.

Novos orçamentos geram uma confirmação ao cliente e um aviso para a loja na fila durável. O envio começa desabilitado por empresa (`nexora_commercial_settings.sends_enabled=false`). Os parâmetros definidos são lembretes da loja a cada 5 minutos até o primeiro atendimento, silêncio do bot por 120 minutos após cada resposta humana e uma recuperação 24 horas depois do registro explícito de encerramento sem venda.

O endpoint `POST /api/n8n/commercial` exige uma credencial de escrita separada, no header `x-nexora-commercial-secret`, comparada com `NEXORA_COMMERCIAL_WEBHOOK_SECRET` (mínimo 32 caracteres). O token de leitura do catálogo não o autoriza.

O webhook Evolution precisa assinar `MESSAGES_UPSERT` e `SEND_MESSAGE`. Na versão 2.3.8, a saída pela API emite `send.message`; ouvir somente a entrada não confirma esse retorno. O receptor aceita esse evento apenas com `fromMe=true`, PN pessoal e identidade autenticada. MID automático já registrado não renova silêncio humano. Um envio API de origem desconhecida fica em revisão persistente, sem ser classificado como resposta humana e sem retry. A revisão é resolvida somente por uma origem conhecida do mesmo MID, empresa e destinatário. Referência de interoperabilidade: [código Evolution 2.3.8](https://raw.githubusercontent.com/EvolutionAPI/evolution-api/2.3.8/src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts).

- Evento Evolution autenticado `messages.upsert`: resolve a empresa pela instância cadastrada e observa somente mensagens pessoais `fromMe=true`. Grupos e LIDs sem PN alternativo associado no evento são ignorados. MIDs automáticos registrados na outbox não iniciam atendimento humano. Saída de origem incerta pausa o bot e exige revisão.
- `{ "action": "policy", "instance": "instancia_cadastrada", "customer_phone": "telefone" }`: consultar antes de qualquer resposta automática. Respeitar `bot_enabled=false`. O fim do silêncio não classifica a negociação como perdida.
- `{ "action": "tick" }`: chamar pelo agendador a cada minuto. Somente empresas explicitamente habilitadas são processadas; os lembretes continuam respeitando o intervalo de cinco minutos.

O dispatcher usa `EVOLUTION_API_URL` e `EVOLUTION_API_KEY` do servidor e a instância da empresa no banco. Reserva a mensagem em transação antes do HTTP, confere conexão e revalida atendimento antes do POST. Aceite exige MID, `fromMe` e destinatário corretos. Timeout, queda do worker ou confirmação incerta ficam em `REVIEW`, sem retry automático. `ACCEPTED` significa aceite pela API; a entrega precisa de ACK ou confirmação do destinatário.

A migração `022_automated_message_origin.sql` acrescenta um registro comum de intenções de envio e observações do WhatsApp, sem texto da mensagem ou credenciais. A intenção é persistida antes do HTTP. Um callback recebido enquanto o resultado ainda é incerto fica pendente, bloqueando novas respostas ao cliente, sem transformar o orçamento em atendimento humano. O MID confirmado resolve a observação como automática; uma resposta humana com outro MID é aplicada com seu horário original depois que os envios incertos forem resolvidos. Timeout ou perda do worker ficam em REVIEW, sem retry. O silêncio humano também pode ser documentado quando não há orçamento.

`POST /api/n8n/commercial` com `action=guard_reply` ou `guard_replies` centraliza as respostas do vendedor. Exige a credencial de escrita, empresa e instância coerentes e um Guard PROCESSING com o mesmo dono e mensagem de origem. Os destinos são derivados do cliente da conversa, da loja cadastrada ou do pedido da mesma empresa; um destino arbitrário no corpo não é usado. Uma atualização de pedido exige comando de loja autorizado. O endpoint confere a pausa novamente antes do POST, registra o MID e nunca interpreta aceite da API como entrega. Simulação exige modo de homologação, envios desabilitados e `dry_run=true` explícito.

Os modelos de homologação com 64 nós ligam as cinco rotas de resposta a esse gateway e exigem confirmação de simulação e do destinatário. As duas versões nativas V3.3 foram publicadas e comparadas integralmente em 25/12, após instalar 022, atualizar 021 e conferir o backend. O vendedor legado de produção ainda precisa ser migrado antes de ser reativado. O export legado de recuperação de carrinho não deve ser ativado em paralelo, pois não possui essas proteções. Ele foi despublicado em 16/12 após preservar uma cópia de retorno; a recuperação comercial nova permanece desabilitada.

Os receptores receberam entrada Evolution real de Viva Festas e Savore em homologação. Na Viva, respostas humanas renovaram a pausa de 120 minutos; depois de simular o vencimento somente no clone, a referência foi reconhecida e uma nova mensagem voltou ao fluxo BOT. Esse exercício não comprova uma espera natural de duas horas. Na Savore, a entrada foi reconhecida e o HUMAN legado foi respeitado sem resposta. Isso não comprova retomada BOT na Savore nem entrega automática de saída. As versões nativas desses testes mantêm respostas simuladas.

Em 23/12, duas mensagens manuais de teste previamente autorizadas foram recebidas nos dois aparelhos e confirmadas pelo usuário. Em 25/12, o replay autenticado do MID já entregue pelo receptor publicado da Savore terminou como `AUTOMATED_MESSAGE`, sem atingir orçamentos e com 14 tabelas preservadas. A Evolution de laboratório foi conferida com os dois eventos, URL e segredo preservados. A entrega manual não é uma resposta automática iniciada pelo Guard, e o replay HTTP não é um novo callback espontâneo do provedor. Envios comerciais continuam desabilitados.

O controle antigo de conversa pode continuar em HUMAN mesmo quando a política comercial volta a BOT. A migração `021_commercial_guard_timeout.sql` acrescenta `nexora_guard_enter_commercial(jsonb,text)` para reconciliar somente uma pausa comercial documentada e vencida. Ela requer as tabelas e funções do Guard já instalado; não substitui nem reaplica sua migração base. O wrapper preserva bloqueios manuais, pedidos mais recentes de atendimento e trabalho com resultado incerto. Pedidos, itens, valores, estoque e resultado da negociação não são alterados.

O receptor precisa chamar esse wrapper tanto na primeira decisão quanto na reavaliação após espera. Se a equipe responder durante a espera, somente a mensagem ainda QUEUED, sem proprietário, é marcada como ignorada; execuções PROCESSING e REVIEW permanecem protegidas. Depois do prazo, uma mensagem ainda na própria fila pode retomar sem ficar presa por causa de si mesma. A instalação do SQL isolada não substitui essa ligação no n8n. O término do silêncio não registra perda ou venda.

## Verificação e implantação

Para o clone `nexora_multiempresas_homologacao`, usar `Dockerfile.homologacao`, nunca o startup direto de produção. O preflight exige identidade do banco, Guard, migrações de orçamento, as duas empresas ativas, participantes de teste distintos e envios comerciais desabilitados. Recusa chave Evolution de envio. O contexto e os catálogos substituem destinos comerciais pelos participantes de teste, ocultam Pix e identificam o ambiente; o checkout aceita somente o cliente de teste configurado. Não executa migrações automaticamente.

`npm test` usa um PostgreSQL embarcado com dados fictícios e HTTP injetado. Não acessa banco de produção nem envia mensagens reais. O workflow do GitHub compila e inicia a imagem Linux com banco fictício inacessível, verificando login e recusa de rotas sem credencial. O lockfile validado foi incorporado ao commit e a imagem base Node24 foi fixada por digest; a instalação usa `npm ci`.

A base Next.js 14.2.23 foi substituída no candidato por Next.js 16.5.0 e React 19.3.1; cookies, parâmetros e sessões usam as APIs assíncronas. Referências oficiais: [boletim que inclui toda a linha 14](https://vercel.com/changelog/next-js-may-2026-security-release), [Next.js 16.5.0](https://github.com/vercel/next.js/releases/tag/v16.5.0), [React 19.3.1](https://github.com/react/react/releases/tag/v19.3.1).

Antes de liberar: conferir o build Linux do commit exato, testar o painel e checkout no navegador em clone, ligar o receptor n8n comum sem recriar pedidos do checkout, validar as duas empresas com seus dispositivos e operadores, conferir backup externo e restauração, e preparar troca de versão com rollback. Habilitar envios somente depois da conferência concreta dos destinatários, instâncias e textos.

## Operação dos pedidos no painel

Savore e Viva Festas usam o WhatsApp da própria empresa para conversar com clientes. Aceitar, marcar pronto, saída para entrega e finalização são ações do painel; outro número de equipe é opcional. O backend confere o operador ativo, a empresa e a transição permitida em transação, sem aceitar destino ou instância fornecidos pelo navegador. Retirada não permite saída para entrega. Repetir a mesma ação não altera novamente o pedido nem envia outro aviso.

Os avisos do painel usam o registro comum de origem antes do HTTP. A conexão, o pedido, sua revisão e a pausa humana são conferidos novamente antes do envio. Callback antecipado fica pendente até conferir o MID. Resultado incerto exige conferência no WhatsApp e não é reenviado automaticamente; aceite da API não comprova entrega. Envios desabilitados e homologação atualizam somente o painel. A finalização limpa somente a memória vinculada ao pedido, cliente e empresa, preservando atendimento humano. Itens, preços e estoque permanecem intactos.

Validação local adicional: 17 cenários SQL com HTTP injetado, sem rede ou mensagens reais. A suíte HTTP compilada cobre sessão, origem, isolamento, revogação do operador e seis cliques concorrentes contra PostgreSQL descartável, com envios desabilitados. A operação comercial requer conferir esse CI no mesmo commit e homologar o caminho atualizado antes da implantação.

## Receptor comercial e fila

O receptor comercial novo e o agendador estão em `n8n/comercial/`, separados dos perfis exclusivos de laboratório. Os modelos são inativos e sem credenciais. O mesmo receptor identifica qualquer empresa pela instância real cadastrada; empresa, destino e conteúdo fornecidos em campos extras não substituem essa identidade.

A entrada pessoal recente é gravada no Guard antes do ACK ao provedor. O worker exige a origem e o proprietário persistidos e só pode ser iniciado uma vez. WAIT conserva a ordem; resultado incerto permanece para revisão sem novo envio. O backend oferece menu e catálogo configurados, confere referência de pedido/orçamento por cliente e empresa e registra solicitação humana. Os avisos do pedido têm chave estável por pedido/finalidade, impedindo renotificação com outro MID ou flag legada limpa. Preços, itens, estoque e numeração continuam pertencendo ao checkout.

Uma única memória legada inequívoca pode ter a chave de sessão normalizada para a instância, preservando seu cliente, conteúdo, flags humanos e timestamps. Memórias ambíguas exigem revisão. O controle comercial volta a BOT somente pelo wrapper já ensaiado e diante de pausa humana documentada e vencida; nova solicitação humana permanece protegida.

A operação comercial não está liberada pela existência destes arquivos. Falta conferir o CI e o receptor nativo no commit exato, configurar os segredos comerciais gerenciados, aplicar o pacote ensaiado com envios desabilitados e testar o percurso automático real antes de habilitar as empresas.
