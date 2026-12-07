-- Fases reorganizadas (pedido da Larissa, 07/12/2026). De 12 para 6:
--   Nomeação · Aceitação/Honorários (aceitação, honorários, planejamento e documentação) ·
--   Elaboração de laudo (análise, cálculos, quesitos e laudo) · Entrega de laudo · Pós-laudo · Pagamento de honorários.
-- Diligências sai. Nenhuma observação se perde: as das fases unidas ou retiradas vão para a fase nova, com o nome da antiga.
-- Nos processos já cadastrados, Nomeação e Aceitação/Honorários ficam feitas, como num cadastro novo,
-- com as datas de nomeação e de aceitação do cadastro (ou a data já marcada na fase antiga).

CREATE TABLE fases_nova (
  processo_id INTEGER NOT NULL REFERENCES processos(id),
  fase TEXT NOT NULL CHECK (fase IN ('nomeacao','aceitacao_honorarios','elaboracao_laudo','entrega_laudo','pos_laudo','pagamento_honorarios')),
  situacao TEXT NOT NULL DEFAULT 'pendente' CHECK (situacao IN ('pendente','feita','nao_se_aplica')),
  data TEXT,
  observacao TEXT,
  atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (processo_id, fase)
);

-- Nomeação: feita em todos os processos.
INSERT INTO fases_nova (processo_id, fase, situacao, data, observacao)
SELECT p.id, 'nomeacao', 'feita', COALESCE(p.data_nomeacao, CASE WHEN f.situacao = 'feita' THEN f.data END), f.observacao
FROM processos p LEFT JOIN fases f ON f.processo_id = p.id AND f.fase = 'nomeacao';

-- Aceitação/Honorários: feita em todos; junta as observações das quatro fases antigas.
INSERT INTO fases_nova (processo_id, fase, situacao, data, observacao)
SELECT p.id, 'aceitacao_honorarios', 'feita',
  COALESCE(p.data_aceitacao, CASE WHEN a.situacao = 'feita' THEN a.data END),
  substr(NULLIF(trim(
    COALESCE('Aceitação: ' || a.observacao || '. ', '') || COALESCE('Honorários: ' || h.observacao || '. ', '') ||
    COALESCE('Planejamento: ' || pl.observacao || '. ', '') || COALESCE('Documentação: ' || d.observacao || '. ', '')), ''), 1, 500)
FROM processos p
LEFT JOIN fases a ON a.processo_id = p.id AND a.fase = 'aceitacao'
LEFT JOIN fases h ON h.processo_id = p.id AND h.fase = 'honorarios'
LEFT JOIN fases pl ON pl.processo_id = p.id AND pl.fase = 'planejamento'
LEFT JOIN fases d ON d.processo_id = p.id AND d.fase = 'documentacao';

-- Elaboração de laudo: feita se o Laudo estava feito, ou se todas as quatro estavam feitas ou "não se aplica" (com ao menos uma feita);
-- "não se aplica" se as quatro estavam assim; senão, pendente. Leva também a observação de Diligências.
INSERT INTO fases_nova (processo_id, fase, situacao, data, observacao)
SELECT id, 'elaboracao_laudo', situacao, CASE WHEN situacao = 'feita' THEN data END, obs FROM (
  SELECT p.id,
    CASE
      WHEN l.situacao = 'feita' THEN 'feita'
      WHEN COALESCE(an.situacao,'pendente') = 'nao_se_aplica' AND COALESCE(ca.situacao,'pendente') = 'nao_se_aplica'
       AND COALESCE(q.situacao,'pendente') = 'nao_se_aplica' AND COALESCE(l.situacao,'pendente') = 'nao_se_aplica' THEN 'nao_se_aplica'
      WHEN COALESCE(an.situacao,'pendente') <> 'pendente' AND COALESCE(ca.situacao,'pendente') <> 'pendente'
       AND COALESCE(q.situacao,'pendente') <> 'pendente' AND COALESCE(l.situacao,'pendente') <> 'pendente' THEN 'feita'
      ELSE 'pendente'
    END AS situacao,
    COALESCE(CASE WHEN l.situacao = 'feita' THEN l.data END,
      (SELECT MAX(x.data) FROM fases x WHERE x.processo_id = p.id AND x.fase IN ('analise','calculos','quesitos','laudo') AND x.situacao = 'feita')) AS data,
    substr(NULLIF(trim(
      COALESCE('Diligências: ' || dl.observacao || '. ', '') || COALESCE('Análise: ' || an.observacao || '. ', '') ||
      COALESCE('Cálculos: ' || ca.observacao || '. ', '') || COALESCE('Quesitos: ' || q.observacao || '. ', '') ||
      COALESCE('Laudo: ' || l.observacao || '. ', '')), ''), 1, 500) AS obs
  FROM processos p
  LEFT JOIN fases dl ON dl.processo_id = p.id AND dl.fase = 'diligencias'
  LEFT JOIN fases an ON an.processo_id = p.id AND an.fase = 'analise'
  LEFT JOIN fases ca ON ca.processo_id = p.id AND ca.fase = 'calculos'
  LEFT JOIN fases q ON q.processo_id = p.id AND q.fase = 'quesitos'
  LEFT JOIN fases l ON l.processo_id = p.id AND l.fase = 'laudo'
) WHERE situacao <> 'pendente' OR obs IS NOT NULL;

-- Entrega de laudo e Pós-laudo: copiadas como estavam.
INSERT INTO fases_nova (processo_id, fase, situacao, data, observacao, atualizado_em)
SELECT processo_id, CASE fase WHEN 'entrega' THEN 'entrega_laudo' ELSE 'pos_laudo' END, situacao, data, observacao, atualizado_em
FROM fases WHERE fase IN ('entrega','pos_laudo');

DROP TABLE fases;
ALTER TABLE fases_nova RENAME TO fases;
