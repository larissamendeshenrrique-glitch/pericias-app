-- Etapa 5: situação de cada uma das 12 fases da perícia em cada processo.
-- Fase sem linha aqui está pendente.

CREATE TABLE IF NOT EXISTS fases (
  processo_id INTEGER NOT NULL REFERENCES processos(id),
  fase TEXT NOT NULL CHECK (fase IN ('nomeacao','aceitacao','honorarios','planejamento','documentacao','diligencias',
    'analise','calculos','quesitos','laudo','entrega','pos_laudo')),
  situacao TEXT NOT NULL DEFAULT 'pendente' CHECK (situacao IN ('pendente','feita','nao_se_aplica')),
  data TEXT,                 -- dia em que foi feita (AAAA-MM-DD)
  observacao TEXT,
  atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (processo_id, fase)
);
