-- Orçamento do catálogo tem referência própria, sem confirmar venda nem reservar estoque.
BEGIN;
DO $destino$
BEGIN
 IF current_database() NOT IN ('nexora','nexora_savore_homologacao','nexora_multiempresas_homologacao') THEN RAISE EXCEPTION 'QUOTE_DATABASE_RECUSADO'; END IF;
 IF to_regclass('public.solicitacoes_orcamento') IS NULL THEN RAISE EXCEPTION 'QUOTE_SCHEMA_BASE_AUSENTE'; END IF;
END $destino$;
ALTER TABLE solicitacoes_orcamento
 ADD COLUMN IF NOT EXISTS referencia TEXT,
 ADD COLUMN IF NOT EXISTS client_order_key TEXT,
 ADD COLUMN IF NOT EXISTS valor_minimo NUMERIC(14,2);
CREATE UNIQUE INDEX IF NOT EXISTS nexora_quote_referencia_uidx ON solicitacoes_orcamento(referencia) WHERE referencia IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS nexora_quote_empresa_checkout_uidx ON solicitacoes_orcamento(empresa_id,client_order_key) WHERE client_order_key IS NOT NULL;
COMMIT;
