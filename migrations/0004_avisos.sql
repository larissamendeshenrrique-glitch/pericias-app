-- Etapa 4: avisos de prazo no celular e no computador.

-- Cada aparelho em que os avisos foram ligados (endereço do serviço de notificações do navegador).
CREATE TABLE IF NOT EXISTS avisos_inscricoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  aparelho TEXT,
  falhas INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  ultimo_aviso_em TEXT
);

-- Cada aviso já mandado, para nunca repetir o mesmo aviso.
-- chave = vencimento + marco (7, 3, 1 ou 0 dias), ou vencimento + "atraso" + dia, para os vencidos.
CREATE TABLE IF NOT EXISTS avisos_enviados (
  prazo_id INTEGER NOT NULL,
  chave TEXT NOT NULL,
  enviado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (prazo_id, chave)
);
