# Receptor comercial multiempresa

Os dois arquivos são modelos inativos e sem credenciais. Não substituem os receptores de laboratório por troca do nome do banco. O mesmo receptor resolve cada instância real em `catalogo_empresas.n8n_instance`; não contém Savore, Viva ou números fixos. O cadastro de outra empresa precisa de instância exclusiva, operador, catálogo e configuração comercial válidos.

O WhatsApp da empresa é o canal humano. Os comandos de aceitar, pronto, entrega e finalização pertencem ao painel. O receptor oferece o menu configurado e o link público, confere referências de pedidos ou orçamentos pelo cliente e empresa e encaminha pedidos de atendimento humano. Não calcula vendas a partir de texto livre, não confirma valores de orçamento e não altera preços, estoque ou numeração.

## Entrada e saída

O webhook exige Header Auth. Configure privadamente a URL `/api/n8n/commercial` no nó de configuração e a credencial de escrita nos três nós HTTP. A credencial de webhook e a credencial interna de escrita têm funções diferentes; não use o token de leitura do catálogo ou a chave da Evolution.

O backend grava a entrada e seu proprietário no Guard **antes** de o n8n responder `received:true`. O processamento usa o pacote persistido, e um token só inicia um worker. A fila reavalia a cada dois segundos; o prazo do Guard encaminha espera/interrupção incerta para revisão, sem roubar o processamento. Não habilite retry nos nós HTTP. Grupos, histórico antigo, mídia não suportada, origem conflitante e reutilização de MID com conteúdo diferente são recusados. Callback de saída é tratado pelo registro comum de origem.

Avisos de pedido usam uma chave por pedido e finalidade, além do MID de entrada. Reenviar a referência com outro MID não repete a notificação. Somente o aceite confirmado das duas saídas marca o pedido notificado; isso não comprova leitura ou entrega. Resultado incerto bloqueia repetição para conferência. Orçamentos usam a fila comercial existente, com lembretes de cinco minutos, silêncio humano renovável de 120 minutos e recuperação 24 horas depois de encerramento explícito sem venda.

## Implantação

Antes de publicar: conferir CI do commit exato; aplicar as migrações ensaiadas com envios desabilitados; configurar a URL pública do catálogo, segredos gerenciados e instâncias/destinos; conferir operadores; importar e revisar os modelos; preservar uma cópia dos webhooks atuais e garantir um único receptor por instância. O agendador deve chamar o backend comercial uma vez por minuto e permanece inativo até a validação. Não reativar recuperadores ou vendedores legados em paralelo.

No clone, configure `dryRun:true` no receptor, o backend em homologação e apenas os participantes permitidos. Esse teste não envia WhatsApp. A confirmação automática física exige teste separado após preparação do corte. Ainda não confundir modelos gerados ou testes locais com publicação comercial.

As execuções destes modelos não salvam os dados completos de sucesso/erro. Confira a configuração aplicada no n8n depois da importação; MID, estado, proprietário e resultados incertos permanecem no banco. Acompanhe execuções com erro e pendências REVIEW; não repita envios sem conferência.

Para retorno, desabilitar envios e parar receptor/agendador novos. Preservar filas e registros de origem para conferência, manter atendimento manual e reverter a imagem se necessário. Não restaurar um banco antigo sobre pedidos novos.

Regenerar os modelos com `node scripts/gerar-receptor-comercial.cjs`.
