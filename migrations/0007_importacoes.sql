-- Etapa 8: cadastro automático a partir da análise.
-- O Claude (pelo conector do Cloudflare, depois do "sim" da Larissa) ou a própria Larissa (colando o código em
-- Processos > Importar) grava aqui os dados em JSON. O servidor do app confere com as MESMAS regras do cadastro
-- manual e cria o processo com o selo "Veio da análise — conferir". Erros ficam registrados aqui, nada é cadastrado pela metade.

CREATE TABLE IF NOT EXISTS importacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  origem TEXT NOT NULL DEFAULT 'claude' CHECK (origem IN ('claude','colado')),
  dados TEXT NOT NULL,
  situacao TEXT NOT NULL DEFAULT 'pendente' CHECK (situacao IN ('pendente','importado','erro')),
  processo_id INTEGER,
  erro TEXT,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  processado_em TEXT
);
CREATE INDEX IF NOT EXISTS importacoes_situacao ON importacoes (situacao);
