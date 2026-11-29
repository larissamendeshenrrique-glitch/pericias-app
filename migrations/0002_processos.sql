-- Etapa 2: processos, partes, advogados, tipos de perícia, anotações e histórico de alterações.

CREATE TABLE IF NOT EXISTS tipos_pericia (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL UNIQUE COLLATE NOCASE,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
INSERT OR IGNORE INTO tipos_pericia (nome) VALUES
  ('Revisional de contrato bancário'),
  ('Revisional de financiamento imobiliário'),
  ('Liquidação/cumprimento de sentença'),
  ('Embargos à execução'),
  ('Superendividamento'),
  ('Apuração de haveres/dissolução societária');

CREATE TABLE IF NOT EXISTS processos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  numero_cnj TEXT NOT NULL UNIQUE CHECK (length(numero_cnj) = 20),   -- só os 20 dígitos
  uf TEXT NOT NULL CHECK (length(uf) = 2),
  tribunal TEXT,
  comarca TEXT,
  vara TEXT,
  tipo_pericia_id INTEGER REFERENCES tipos_pericia(id),
  juiz TEXT,
  data_nomeacao TEXT,     -- AAAA-MM-DD
  data_aceitacao TEXT,    -- AAAA-MM-DD
  status TEXT NOT NULL CHECK (status IN ('aguardando_aceite','aguardando_honorarios','resposta_impugnacao',
    'em_andamento','aguardando_documentos','laudo_entregue','em_esclarecimentos','concluido','encerrado_sem_laudo')),
  origem TEXT NOT NULL DEFAULT 'manual' CHECK (origem IN ('manual','analise')),  -- 'analise' = veio da análise do Claude
  conferido_em TEXT,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS processos_uf ON processos (uf);
CREATE INDEX IF NOT EXISTS processos_status ON processos (status);

CREATE TABLE IF NOT EXISTS partes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  processo_id INTEGER NOT NULL REFERENCES processos(id),
  polo TEXT NOT NULL CHECK (polo IN ('autor','reu','terceiro')),
  nome TEXT NOT NULL,
  ordem INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS partes_processo ON partes (processo_id);

CREATE TABLE IF NOT EXISTS advogados (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  processo_id INTEGER NOT NULL REFERENCES processos(id),
  nome TEXT NOT NULL,
  oab TEXT,
  polo TEXT CHECK (polo IS NULL OR polo IN ('autor','reu','terceiro')),
  email TEXT,
  telefone TEXT,
  ordem INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS advogados_processo ON advogados (processo_id);

CREATE TABLE IF NOT EXISTS anotacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  processo_id INTEGER NOT NULL REFERENCES processos(id),
  texto TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS anotacoes_processo ON anotacoes (processo_id);

-- Registro automático de tudo o que muda no processo (quem: sempre a usuária; o quê e quando).
CREATE TABLE IF NOT EXISTS processo_historico (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  processo_id INTEGER NOT NULL REFERENCES processos(id),
  acao TEXT NOT NULL,          -- criado, alterado, status, conferido, anotacao_excluida
  detalhes TEXT,               -- JSON com as mudanças campo a campo
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS historico_processo ON processo_historico (processo_id);
