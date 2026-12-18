# Receptores de homologação

Perfis separados e inativos para Savore e Viva Festas. São modelos SEM credenciais e SEM participantes preenchidos. Recusam outro banco que não seja `nexora_multiempresas_homologacao` e recusam o ambiente se envios comerciais estiverem habilitados. As respostas padrão são simuladas.

Não publicar estes modelos como fluxo de produção. Para teste nativo, configure as credenciais de homologação e os três participantes em particular; confirme também a retenção de execução no próprio n8n, pois a importação não aplica todas as configurações. Uma única instância de laboratório exige testar um receptor por vez.

O teste `tests/n8n-receiver.test.cjs` executa os 61 nós e conexões de cada perfil em um interpretador local, com SQL real no PGlite e a política comercial real, sem HTTP externo. Inclui pausa renovada durante WAIT, retomada após 120 minutos, isolamento entre empresas, origem/grupos, duplicação, autorização da loja e auditoria sem telefone/cabeçalhos. Isso não substitui o teste físico de WhatsApp nem comprova entrega de saída.
