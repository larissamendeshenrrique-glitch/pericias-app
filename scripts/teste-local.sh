#!/usr/bin/env bash
# Testes do servidor contra o ambiente local (wrangler dev --local, com scripts/seed-local.sql aplicado).
# Uso: bash scripts/teste-local.sh
set -u
B=http://127.0.0.1:8787
c() { curl -s --noproxy '*' "$@"; }
OK=0; FALHA=0
confere() { if [ "$2" = "$3" ]; then OK=$((OK+1)); echo "  ok    $1"; else FALHA=$((FALHA+1)); echo "  FALHA $1 (esperado: $2, obtido: $3)"; fi; }
cod() { c -o /dev/null -w '%{http_code}' "$@"; }
J='Content-Type: application/json'
campo() { python3 -c "import sys,json; d=json.load(sys.stdin); print(eval('d'+sys.argv[1]))" "$1" 2>/dev/null; }
sql() { npx wrangler d1 execute pericias-db --local --json --command "$1" 2>/dev/null; }
T=teste-token-local-123456789
EMAIL=teste@exemplo.local

echo "Sem login"
confere "rotas protegidas exigem login" 401 "$(cod $B/api/processos)"
confere "quem sou eu sem login responde vazio" None "$(c $B/api/auth/eu | campo "['usuario']")"
confere "entrar sem senha criada é recusado" 401 "$(cod -X POST -H "$J" -d "{\"email\":\"$EMAIL\",\"senha\":\"qualquer123\"}" $B/api/auth/entrar)"

echo "Primeiro acesso"
confere "link válido abre" 200 "$(cod $B/api/acesso/$T)"
confere "link mostra o e-mail" "$EMAIL" "$(c $B/api/acesso/$T | campo "['email']")"
confere "link inexistente é recusado" 404 "$(cod $B/api/acesso/nao-existe-este-codigo-aqui)"
confere "link com caracteres estranhos é recusado" 404 "$(cod "$B/api/acesso/abc%27%20OR%201=1")"
confere "senha curta é recusada" 400 "$(cod -X POST -H "$J" -d '{"senha":"abc1"}' $B/api/acesso/$T)"
confere "senha sem número é recusada" 400 "$(cod -X POST -H "$J" -d '{"senha":"somenteletras"}' $B/api/acesso/$T)"
confere "pedido vindo de outro site é recusado" 403 "$(cod -X POST -H "$J" -H 'Origin: https://site-malicioso.example' -d '{"senha":"Pericia2026ok"}' $B/api/acesso/$T)"
CK=$(c -D - -o /dev/null -X POST -H "$J" -d '{"senha":"Pericia2026ok"}' $B/api/acesso/$T | grep -i '^set-cookie' | sed 's/.*lm_sessao=\([^;]*\).*/\1/' | tr -d '\r')
confere "senha criada abre sessão" 1 "$([ -n "$CK" ] && echo 1 || echo 0)"
confere "link não pode ser usado de novo" 404 "$(cod $B/api/acesso/$T)"
A="Cookie: lm_sessao=$CK"
confere "sessão identifica a usuária" "$EMAIL" "$(c -H "$A" $B/api/auth/eu | campo "['usuario']['email']")"
confere "com login, rota inexistente dá 404 (não 401)" 404 "$(cod -H "$A" $B/api/qualquer-coisa)"
confere "senha não fica guardada em texto" 1 "$(sql "SELECT senha_hash FROM usuarios WHERE id=1" | grep -c 'pbkdf2\$100000\$')"

echo "Entrar"
confere "senha errada é recusada" 401 "$(cod -X POST -H "$J" -d "{\"email\":\"$EMAIL\",\"senha\":\"errada123\"}" $B/api/auth/entrar)"
confere "e-mail inexistente dá a mesma resposta" 401 "$(cod -X POST -H "$J" -d '{"email":"ninguem@exemplo.local","senha":"errada123"}' $B/api/auth/entrar)"
confere "senha certa entra (e-mail em maiúsculas)" 200 "$(cod -X POST -H "$J" -d '{"email":"TESTE@exemplo.local","senha":"Pericia2026ok"}' $B/api/auth/entrar)"
C2=$(c -D - -o /dev/null -X POST -H "$J" -d "{\"email\":\"$EMAIL\",\"senha\":\"Pericia2026ok\"}" $B/api/auth/entrar | grep -i '^set-cookie' | tr -d '\r')
confere "cookie é HttpOnly, Secure e SameSite" 1 "$(echo "$C2" | grep -c 'HttpOnly; Secure; SameSite=Lax; Max-Age=2592000')"

echo "Bloqueio após 5 tentativas"
for i in 1 2 3 4 5; do cod -X POST -H "$J" -d "{\"email\":\"$EMAIL\",\"senha\":\"errada$i\"}" $B/api/auth/entrar >/dev/null; done
confere "sexta tentativa fica bloqueada" 429 "$(cod -X POST -H "$J" -d "{\"email\":\"$EMAIL\",\"senha\":\"errada6\"}" $B/api/auth/entrar)"
confere "nem a senha certa entra durante o bloqueio" 429 "$(cod -X POST -H "$J" -d "{\"email\":\"$EMAIL\",\"senha\":\"Pericia2026ok\"}" $B/api/auth/entrar)"
confere "sessão já aberta continua valendo" "$EMAIL" "$(c -H "$A" $B/api/auth/eu | campo "['usuario']['email']")"
sql "UPDATE usuarios SET bloqueado_ate = NULL, tentativas_falhas = 0 WHERE id = 1" >/dev/null

echo "Conta única"
confere "o banco recusa uma segunda usuária" 1 "$(npx wrangler d1 execute pericias-db --local --command "INSERT INTO usuarios (nome, email) VALUES ('Outra', 'outra@exemplo.local')" 2>&1 | grep -c 'única usuária')"

echo "Processos (Etapa 2)"
P1='{"numero_cnj":"0719289-69.2025.8.07.0020","uf":"DF","tribunal":"TJDFT","comarca":"Águas Claras","vara":"2ª Vara Cível","tipo_pericia_id":1,"juiz":"Juiz Teste","data_nomeacao":"2026-09-01","data_aceitacao":"2026-09-05","status":"aguardando_aceite","partes":[{"polo":"autor","nome":"Fulana de Tal"},{"polo":"reu","nome":"Banco Teste S.A."}],"advogados":[{"nome":"Dra. Advogada","oab":"DF 12345","polo":"autor","email":"adv@exemplo.local","telefone":"(61) 90000-0000"}]}'
confere "lista exige login" 401 "$(cod $B/api/processos)"
confere "tipos sugeridos já existem (6)" 6 "$(c -H "$A" $B/api/tipos-pericia | campo "['tipos'].__len__()")"
confere "número com dígito errado é recusado" 400 "$(cod -X POST -H "$A" -H "$J" -d "${P1/0719289-69/0719289-68}" $B/api/processos)"
confere "sem estado é recusado" 400 "$(cod -X POST -H "$A" -H "$J" -d "${P1/\"uf\":\"DF\"/\"uf\":\"XX\"}" $B/api/processos)"
confere "aceitação antes da nomeação é recusada" 400 "$(cod -X POST -H "$A" -H "$J" -d "${P1/2026-09-05/2026-08-01}" $B/api/processos)"
confere "data impossível é recusada" 400 "$(cod -X POST -H "$A" -H "$J" -d "${P1/2026-09-05/2026-02-30}" $B/api/processos)"
confere "status desconhecido é recusado" 400 "$(cod -X POST -H "$A" -H "$J" -d "${P1/aguardando_aceite/inventado}" $B/api/processos)"
ID=$(c -X POST -H "$A" -H "$J" -d "$P1" $B/api/processos | campo "['id']")
confere "processo válido é cadastrado" 1 "$([ -n "$ID" ] && [ "$ID" != None ] && echo 1 || echo 0)"
confere "mesmo número não entra duas vezes" 409 "$(cod -X POST -H "$A" -H "$J" -d "$P1" $B/api/processos)"
confere "número guardado só com dígitos" 07192896920258070020 "$(c -H "$A" $B/api/processos/$ID | campo "['processo']['numero_cnj']")"
confere "partes guardadas" 2 "$(c -H "$A" $B/api/processos/$ID | campo "['processo']['partes'].__len__()")"
confere "advogado guardado" "DF 12345" "$(c -H "$A" $B/api/processos/$ID | campo "['processo']['advogados'][0]['oab']")"
confere "histórico registra a criação" criado "$(c -H "$A" $B/api/processos/$ID | campo "['historico'][0]['acao']")"
P2=$(echo "$P1" | sed 's/aguardando_aceite/em_andamento/; s/Juiz Teste/Juíza Nova/')
confere "edição salva" 200 "$(cod -X PUT -H "$A" -H "$J" -d "$P2" $B/api/processos/$ID)"
confere "histórico mostra o que mudou (2 campos)" 2 "$(c -H "$A" $B/api/processos/$ID | campo "['historico'][0]['detalhes'].__len__()")"
confere "histórico guarda valor antigo" "Juiz Teste" "$(c -H "$A" $B/api/processos/$ID | campo "['historico'][0]['detalhes'][0]['de']")"
confere "salvar sem mudança não polui o histórico" 0 "$(c -X PUT -H "$A" -H "$J" -d "$P2" $B/api/processos/$ID | campo "['mudancas']")"
confere "troca rápida de status" 200 "$(cod -X POST -H "$A" -H "$J" -d '{"status":"resposta_impugnacao"}' $B/api/processos/$ID/status)"
confere "status novo gravado" resposta_impugnacao "$(c -H "$A" $B/api/processos/$ID | campo "['processo']['status']")"
confere "anotação salva" 201 "$(cod -X POST -H "$A" -H "$J" -d '{"texto":"Intimada por e-mail em 28/11."}' $B/api/processos/$ID/anotacoes)"
confere "anotação vazia é recusada" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"texto":"   "}' $B/api/processos/$ID/anotacoes)"
confere "lista traz o processo com as partes" "Fulana de Tal" "$(c -H "$A" $B/api/processos | campo "['processos'][0]['partes'][0]['nome']")"
confere "tipo em uso não pode ser apagado" 409 "$(cod -X DELETE -H "$A" $B/api/tipos-pericia/1)"
confere "tipo com nome repetido é recusado" 409 "$(cod -X POST -H "$A" -H "$J" -d '{"nome":"superendividamento"}' $B/api/tipos-pericia)"
TID=$(c -X POST -H "$A" -H "$J" -d '{"nome":"Tipo de teste"}' $B/api/tipos-pericia | campo "['id']")
confere "tipo novo é criado e pode ser apagado" 200 "$(cod -X DELETE -H "$A" $B/api/tipos-pericia/$TID)"
confere "excluir com número errado não apaga" 400 "$(cod -X DELETE -H "$A" -H "$J" -d '{"confirmacao":"0000000-00.0000.0.00.0000"}' $B/api/processos/$ID)"
confere "processo continua lá" 200 "$(cod -H "$A" $B/api/processos/$ID)"
confere "excluir com o número certo apaga" 200 "$(cod -X DELETE -H "$A" -H "$J" -d '{"confirmacao":"0719289-69.2025.8.07.0020"}' $B/api/processos/$ID)"
confere "processo excluído some" 404 "$(cod -H "$A" $B/api/processos/$ID)"
confere "partes do excluído também somem" 0 "$(sql "SELECT COUNT(*) AS n FROM partes" | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')"
confere "exclusão fica registrada" 1 "$(sql "SELECT COUNT(*) AS n FROM auditoria WHERE acao='processo_excluido'" | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')"
confere "id inválido responde 404" 404 "$(cod -H "$A" $B/api/processos/abc)"

echo "Prazos (Etapa 3)"
PX='{"numero_cnj":"5182378-03.2025.8.09.0011","uf":"GO","status":"em_andamento","partes":[{"polo":"autor","nome":"Autora Teste"}]}'
PID=$(c -X POST -H "$A" -H "$J" -d "$PX" $B/api/processos | campo "['id']")
Z1='{"tipo":"entrega_laudo","forma":"uteis","data_inicio":"2026-12-03","dias":15}'
confere "prazos exigem login" 401 "$(cod $B/api/prazos)"
confere "prazo sem tipo é recusado" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"forma":"uteis","data_inicio":"2026-12-03","dias":15}' $B/api/processos/$PID/prazos)"
confere "tipo Outro exige descrição" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"tipo":"outro","forma":"uteis","data_inicio":"2026-12-03","dias":5}' $B/api/processos/$PID/prazos)"
confere "dias fora de 1 a 365 é recusado" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"tipo":"aceite","forma":"uteis","data_inicio":"2026-12-03","dias":0}' $B/api/processos/$PID/prazos)"
confere "15 dias úteis desde 03/12/2026 vence 26/01/2027 (recesso)" 2027-01-26 "$(c -X POST -H "$A" -H "$J" -d "$Z1" $B/api/processos/$PID/prazos | campo "['vencimento']")"
ZID=$(c -H "$A" $B/api/processos/$PID/prazos | campo "['prazos'][0]['id']")
confere "6 dias úteis desde 12/11/2026 pula 20/11 (vence 23/11)" 2026-11-23 "$(c -X POST -H "$A" -H "$J" -d '{"tipo":"aceite","forma":"uteis","data_inicio":"2026-11-12","dias":6}' $B/api/processos/$PID/prazos | campo "['vencimento']")"
confere "data certa é guardada como veio" 2026-12-15 "$(c -X POST -H "$A" -H "$J" -d '{"tipo":"outro","descricao":"Reunião com assistente","forma":"data_certa","data_certa":"2026-12-15"}' $B/api/processos/$PID/prazos | campo "['vencimento']")"
confere "ajuste à mão sem motivo é recusado" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"tipo":"aceite","forma":"uteis","data_inicio":"2026-11-12","dias":5,"ajuste":{"data":"2026-11-24"}}' $B/api/processos/$PID/prazos)"
confere "ajuste à mão com motivo vale" 2026-11-24 "$(c -X POST -H "$A" -H "$J" -d '{"tipo":"esclarecimentos","forma":"uteis","data_inicio":"2026-11-12","dias":5,"ajuste":{"data":"2026-11-24","motivo":"Feriado local"}}' $B/api/processos/$PID/prazos | campo "['vencimento']")"
confere "lista geral de abertos traz 4 prazos" 4 "$(c -H "$A" $B/api/prazos | campo "['prazos'].__len__()")"
confere "lista vem ordenada pelo vencimento" 2026-11-23 "$(c -H "$A" $B/api/prazos | campo "['prazos'][0]['vencimento']")"
confere "prorrogar para data anterior é recusado" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"modo":"data","nova_data":"2027-01-20","motivo":"teste"}' $B/api/prazos/$ZID/prorrogar)"
confere "prorrogar sem motivo é recusado" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"modo":"dias","dias":5}' $B/api/prazos/$ZID/prorrogar)"
confere "prorrogar 5 dias úteis a partir de 26/01/2027 dá 02/02/2027" 2027-02-02 "$(c -X POST -H "$A" -H "$J" -d '{"modo":"dias","dias":5,"motivo":"Deferido pelo juízo"}' $B/api/prazos/$ZID/prorrogar | campo "['vencimento']")"
confere "histórico do prazo guarda a prorrogação" "2027-01-26" "$(c -H "$A" $B/api/processos/$PID/prazos | campo "['eventos'][0]['de']")"
confere "concluir" 200 "$(cod -X POST -H "$A" $B/api/prazos/$ZID/concluir)"
confere "concluído sai da lista de abertos" 3 "$(c -H "$A" $B/api/prazos | campo "['prazos'].__len__()")"
confere "aparece nos concluídos" 1 "$(c -H "$A" "$B/api/prazos?situacao=concluidos" | campo "['prazos'].__len__()")"
confere "reabrir (desfazer)" 200 "$(cod -X POST -H "$A" $B/api/prazos/$ZID/reabrir)"
confere "reaberto volta para os abertos" 4 "$(c -H "$A" $B/api/prazos | campo "['prazos'].__len__()")"
confere "editar recalcula" 1 "$(c -X PUT -H "$A" -H "$J" -d '{"tipo":"entrega_laudo","forma":"uteis","data_inicio":"2026-12-03","dias":10}' $B/api/prazos/$ZID | campo "['mudancas']")"
confere "vencimento recalculado na edição" 2026-12-17 "$(c -H "$A" $B/api/processos/$PID/prazos | python3 -c "import sys,json; print([x['vencimento'] for x in json.load(sys.stdin)['prazos'] if x['id']==$ZID][0])")"
confere "histórico do processo mostra os prazos" 1 "$(c -H "$A" $B/api/processos/$PID | python3 -c "import sys,json; d=json.load(sys.stdin); print(int(any(h['acao']=='prazo' for h in d['historico'])))")"
confere "excluir prazo" 200 "$(cod -X DELETE -H "$A" $B/api/prazos/$ZID)"
confere "prazo excluído some" 404 "$(cod -X POST -H "$A" $B/api/prazos/$ZID/concluir)"
confere "excluir o processo apaga os prazos dele" 0 "$(c -X DELETE -H "$A" -H "$J" -d '{"confirmacao":"5182378-03.2025.8.09.0011"}' $B/api/processos/$PID >/dev/null; c -H "$A" $B/api/prazos | campo "['prazos'].__len__()")"

echo "Sair"
confere "sair responde ok" 200 "$(cod -X POST -H "$A" $B/api/auth/sair)"
confere "depois de sair a sessão não vale mais" None "$(c -H "$A" $B/api/auth/eu | campo "['usuario']")"
confere "rota protegida volta a exigir login" 401 "$(cod -H "$A" $B/api/processos)"

echo "Proteções das telas"
H=$(c -D - -o /dev/null $B/)
confere "página tem política de segurança (CSP)" 1 "$(echo "$H" | grep -ci "content-security-policy: default-src 'self'")"
confere "página não pode ser embutida em outro site" 1 "$(echo "$H" | grep -ci 'x-frame-options: DENY')"
confere "API não fica em cache" 1 "$(c -D - -o /dev/null $B/api/auth/eu | grep -ci 'cache-control: no-store')"
confere "atalho (manifest) disponível" 200 "$(cod $B/manifest.webmanifest)"
confere "ícone do iPhone disponível" 200 "$(cod $B/icone-180.png)"

echo
echo "Resultado: $OK ok, $FALHA falha(s)"
[ "$FALHA" = 0 ]
