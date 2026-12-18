-- Uma amostra de checkout SOMENTE no clone; reusar chave nao reserva estoque novamente.
WITH empresa AS (
 SELECT * FROM catalogo_empresas WHERE slug='savore' AND n8n_instance='savoregourmet'
  AND ativo AND NOT bloqueado FOR UPDATE
), existente AS (
 SELECT p.* FROM pedidos p JOIN empresa e ON e.slug=p.company WHERE p.client_order_key=$1
), produto AS (
 SELECT p.*,e.n8n_next_order_number AS numero FROM catalogo_produtos p JOIN empresa e ON e.id=p.empresa_id
 WHERE $5::boolean AND NOT EXISTS(SELECT 1 FROM existente) AND p.ativo
  AND COALESCE(p.is_available,true) AND p.tipo_preco='fixo' AND p.preco>0
  AND COALESCE(p.variacoes,'[]'::jsonb)='[]'::jsonb
  AND (NOT COALESCE(p.track_stock,false) OR p.stock_quantity>=2)
 ORDER BY p.id LIMIT 1 FOR UPDATE OF p
), novo AS (
 INSERT INTO pedidos(pedido_id,company,session_id,numero_sequencial,numero_dia,cliente,telefone,
  status,total,subtotal_produtos,pagamento,entrega_retirada,confirmado_em,client_order_key)
 SELECT $2,'savore',$3||'_savore',numero,numero,'Cliente simulado homologacao',$3,
  'confirmado',preco*2,preco*2,'pix','retirada',NOW(),$1 FROM produto RETURNING *
), itens AS (
 INSERT INTO pedido_itens(pedido_id,produto,product_id,nome_produto,quantidade,preco_unitario,subtotal,variacoes_escolhidas)
 SELECT n.pedido_id,p.codigo,p.id,p.nome,2,p.preco,p.preco*2,'{}'::jsonb FROM novo n CROSS JOIN produto p RETURNING id
), estoque AS (
 UPDATE catalogo_produtos p SET stock_quantity=p.stock_quantity-2 FROM produto x,novo n
 WHERE p.id=x.id AND p.track_stock RETURNING p.id,p.stock_quantity
), movimento AS (
 INSERT INTO stock_movements(product_id,business_id,type,quantity,previous_quantity,new_quantity,reason,order_id)
 SELECT p.id,e.id,'saida',2,p.stock_quantity,s.stock_quantity,'Checkout simulado homologacao',n.pedido_id
 FROM estoque s JOIN produto p ON p.id=s.id CROSS JOIN empresa e CROSS JOIN novo n RETURNING id
), contador AS (
 UPDATE catalogo_empresas e SET n8n_next_order_number=n.numero_sequencial+1 FROM novo n
 WHERE e.slug=n.company RETURNING e.id
), escolhido AS (SELECT *,true AS criado FROM novo UNION ALL SELECT *,false AS criado FROM existente)
SELECT p.pedido_id,p.company,p.numero_sequencial,p.session_id AS session_checkout,
 p.telefone,p.total,p.criado AS checkout_criado,
 COALESCE((SELECT id FROM produto),(SELECT product_id FROM pedido_itens WHERE pedido_id=p.pedido_id ORDER BY id LIMIT 1)) AS product_id,
 COALESCE((SELECT CASE WHEN track_stock THEN stock_quantity-2 ELSE stock_quantity END FROM produto),
  (SELECT cp.stock_quantity FROM catalogo_produtos cp JOIN pedido_itens i ON i.product_id=cp.id WHERE i.pedido_id=p.pedido_id ORDER BY i.id LIMIT 1)) AS estoque_apos_checkout,
 e.id::text AS business_id,e.n8n_instance,
 (SELECT count(*)::int FROM pedidos WHERE company='savore')+(CASE WHEN p.criado THEN 1 ELSE 0 END) AS pedidos_apos_checkout,
 $3::text AS cliente_simulado,$4::text AS loja_simulada
FROM escolhido p CROSS JOIN empresa e;
