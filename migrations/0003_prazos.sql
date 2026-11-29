-- Etapa 3: prazos de cada processo e o histórico de cada prazo (ajustes, prorrogações, conclusão).

CREATE TABLE IF NOT EXISTS prazos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  processo_id INTEGER NOT NULL REFERENCES processos(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('aceite','proposta_honorarios','entrega_laudo','esclarecimentos','outro')),
  descricao TEXT,
  forma TEXT NOT NULL CHECK (forma IN ('uteis','corridos','data_certa')),
  data_inicio TEXT,               -- data da intimação (AAAA-MM-DD); vazia quando é data certa
  dias INTEGER CHECK (dias IS NULL OR (dias BETWEEN 1 AND 365)),
  vencimento_calculado TEXT NOT NULL,   -- o que a contagem deu
  vencimento TEXT NOT NULL,             -- o que vale (pode ter sido ajustado à mão ou prorrogado)
  ajuste_motivo TEXT,                   -- preenchido quando a data foi mudada à mão no cadastro/edição
  concluido_em TEXT,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS prazos_processo ON prazos (processo_id);
CREATE INDEX IF NOT EXISTS prazos_vencimento ON prazos (concluido_em, vencimento);

CREATE TABLE IF NOT EXISTS prazo_eventos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  prazo_id INTEGER NOT NULL REFERENCES prazos(id),
  acao TEXT NOT NULL CHECK (acao IN ('criado','alterado','prorrogado','concluido','reaberto')),
  de TEXT,
  para TEXT,
  motivo TEXT,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS prazo_eventos_prazo ON prazo_eventos (prazo_id);
