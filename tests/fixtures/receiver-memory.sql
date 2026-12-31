CREATE TABLE memoria_comercial (id SERIAL PRIMARY KEY,session_id TEXT UNIQUE NOT NULL,user_id TEXT,company TEXT,
 mensagem TEXT,precisa_humano BOOLEAN DEFAULT false,intent TEXT,ultima_acao TEXT,lead_stage TEXT,temperatura TEXT,
 pedido_atual JSONB,pedido_id TEXT,produto_pendente TEXT,tipo_entrega TEXT,endereco_entrega TEXT,
 latitude_entrega NUMERIC,longitude_entrega NUMERIC,recuperacao_enviada BOOLEAN,
 recuperacao_enviada_em TIMESTAMP,resposta TEXT,updated_at TIMESTAMP DEFAULT NOW());;
