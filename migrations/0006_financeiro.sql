-- Etapa 6: honorários (propostos, arbitrados, contratados), parcelas, recebimentos com retenções e baixas de saldo.
-- Valores em centavos. Sem despesas e reembolsos, por decisão da Larissa.

-- Cada valor registrado fica guardado (histórico); o vigente de cada tipo é o mais recente.
CREATE TABLE IF NOT EXISTS honorarios_valores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  processo_id INTEGER NOT NULL REFERENCES processos(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('proposto','arbitrado','contratado')),
  data TEXT NOT NULL,                       -- data da proposta, da decisão ou do contrato
  horas REAL CHECK (horas IS NULL OR horas > 0),
  valor_hora_centavos INTEGER CHECK (valor_hora_centavos IS NULL OR valor_hora_centavos > 0),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  observacao TEXT,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS honorarios_processo ON honorarios_valores (processo_id);

CREATE TABLE IF NOT EXISTS parcelas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  processo_id INTEGER NOT NULL REFERENCES processos(id),
  numero INTEGER NOT NULL,
  vencimento TEXT NOT NULL,
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS parcelas_processo ON parcelas (processo_id);

-- Recebimento de honorários: valor bruto, retenções informadas pela Larissa (o app não calcula imposto).
CREATE TABLE IF NOT EXISTS recebimentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  processo_id INTEGER NOT NULL REFERENCES processos(id),
  data TEXT NOT NULL,
  bruto_centavos INTEGER NOT NULL CHECK (bruto_centavos > 0),
  ir_centavos INTEGER NOT NULL DEFAULT 0 CHECK (ir_centavos >= 0),
  inss_centavos INTEGER NOT NULL DEFAULT 0 CHECK (inss_centavos >= 0),
  iss_centavos INTEGER NOT NULL DEFAULT 0 CHECK (iss_centavos >= 0),
  outras_centavos INTEGER NOT NULL DEFAULT 0 CHECK (outras_centavos >= 0),
  origem TEXT NOT NULL CHECK (origem IN ('alvara','estado','parte','outro')),
  adiantamento INTEGER NOT NULL DEFAULT 0 CHECK (adiantamento IN (0,1)),
  parcela_id INTEGER REFERENCES parcelas(id),
  observacao TEXT,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  CHECK (ir_centavos + inss_centavos + iss_centavos + outras_centavos <= bruto_centavos)
);
CREATE INDEX IF NOT EXISTS recebimentos_processo ON recebimentos (processo_id);
CREATE INDEX IF NOT EXISTS recebimentos_data ON recebimentos (data);

-- Baixa de saldo: valor que não será mais recebido (destituição, acordo, encerrado sem laudo...), com motivo.
CREATE TABLE IF NOT EXISTS baixas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  processo_id INTEGER NOT NULL REFERENCES processos(id),
  data TEXT NOT NULL,
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  motivo TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS baixas_processo ON baixas (processo_id);
