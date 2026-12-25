# Receptores de homologação

Perfis separados e inativos para Savore e Viva Festas. São modelos SEM credenciais e SEM participantes preenchidos. Recusam outro banco que não seja `nexora_multiempresas_homologacao` e recusam o ambiente se envios comerciais estiverem habilitados. As respostas padrão são simuladas.

Não publicar estes modelos como fluxo de produção. Para teste nativo, configure as credenciais de homologação e os três participantes em particular; confirme também a retenção de execução no próprio n8n, pois a importação não aplica todas as configurações. Uma única instância de laboratório exige testar um receptor por vez.

O teste `tests/n8n-receiver.test.cjs` executa os 64 nós e conexões de cada perfil em um interpretador local, com SQL real no PGlite e a política comercial real, sem HTTP externo. Inclui pausa renovada durante WAIT, retomada após 120 minutos, isolamento entre empresas, origem/grupos, duplicação, autorização da loja e auditoria sem telefone/cabeçalhos. Isso não substitui o teste físico de WhatsApp nem comprova entrega de saída.

Menu, confirmação do cliente, aviso à loja, atualização do pedido e atendimento humano passam pelo endpoint central `guard_replies`. Nesta homologação, cada resultado precisa ser explicitamente SIMULATED, com zero envio real e destino igual ao participante esperado. A API exige um Guard PROCESSING com o mesmo dono e mensagem de origem; resolve empresa, instância e destinatário no banco. Não configurar URL/chave Evolution nestes nós.

Aplicar a migração 022 e o wrapper 021 atualizado no clone, validar o backend correspondente e só depois atualizar estes receptores. O preflight exige a função de controle de origem. Nenhum desses passos habilita envio comercial. A versão publicada anteriormente no n8n possui 61 nós; estes modelos novos precisam de homologação nativa antes de substituir essa versão.
