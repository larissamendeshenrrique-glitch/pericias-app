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

echo "Avisos e calendário (Etapa 4)"
HOJE=$(TZ=America/Sao_Paulo date +%F)
d() { TZ=America/Sao_Paulo date -d "$HOJE $1 day" +%F; }
PA=$(c -X POST -H "$A" -H "$J" -d '{"numero_cnj":"0719289-69.2025.8.07.0020","uf":"DF","status":"em_andamento","comarca":"Águas Claras"}' $B/api/processos | campo "['id']")
for n in 7 3 1 0 -2 5 2; do c -o /dev/null -X POST -H "$A" -H "$J" -d "{\"tipo\":\"outro\",\"descricao\":\"Teste $n\",\"forma\":\"data_certa\",\"data_certa\":\"$(d $n)\"}" $B/api/processos/$PA/prazos; done
confere "avisos exigem login" 401 "$(cod $B/api/avisos)"
CH=$(c -H "$A" $B/api/avisos | campo "['chave']")
confere "chave pública do app tem 65 bytes" 87 "${#CH}"
confere "inscrição inválida é recusada" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"endpoint":"ftp://x","keys":{"p256dh":"a","auth":"b"}}' $B/api/avisos/inscricoes)"
K='"keys":{"p256dh":"BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM","auth":"tBHItJI5svbpez7KI4CCXg"}'
confere "aparelho 1 inscrito" 201 "$(cod -X POST -H "$A" -H "$J" -d "{\"endpoint\":\"http://127.0.0.1:8799/push/iphone\",$K,\"aparelho\":\"iPhone\"}" $B/api/avisos/inscricoes)"
confere "aparelho 2 inscrito" 201 "$(cod -X POST -H "$A" -H "$J" -d "{\"endpoint\":\"http://127.0.0.1:8799/push/computador\",$K,\"aparelho\":\"Computador\"}" $B/api/avisos/inscricoes)"
confere "aparelho que sumiu inscrito" 201 "$(cod -X POST -H "$A" -H "$J" -d "{\"endpoint\":\"http://127.0.0.1:8799/push/sumiu\",$K,\"aparelho\":\"Velho\"}" $B/api/avisos/inscricoes)"
: > /tmp/receptor.jsonl
c -o /dev/null "$B/cdn-cgi/handler/scheduled?cron=*/15+*+*+*+*"; sleep 2
confere "rotina mandou um aviso a cada aparelho (3)" 3 "$(wc -l < /tmp/receptor.jsonl | tr -d ' ')"
confere "aparelho que o serviço diz não existir (410) sai da lista" 2 "$(c -H "$A" $B/api/avisos | campo "['inscricoes'].__len__()")"
confere "avisos marcados: 7, 3, 1, 0 dias e o vencido (5); 5 e 2 dias não avisam" 5 "$(sql "SELECT COUNT(*) AS n FROM avisos_enviados" | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')"
confere "assinatura VAPID válida e aviso vazio" 3 "$(python3 /tmp/confere_vapid.py)"
: > /tmp/receptor.jsonl
c -o /dev/null "$B/cdn-cgi/handler/scheduled?cron=*/15+*+*+*+*"; sleep 2
confere "rodar de novo não repete nenhum aviso" 0 "$(wc -l < /tmp/receptor.jsonl | tr -d ' ')"
AG=$(c -H "$A" $B/api/avisos/agora)
confere "o aparelho recebe os 5 avisos do dia" 5 "$(echo "$AG" | campo "['total']")"
confere "aviso do vencido diz há quantos dias" "Prazo vencido há 2 dias" "$(echo "$AG" | campo "['avisos'][0]['titulo']")"
confere "aviso de hoje" "Prazo vence HOJE" "$(echo "$AG" | campo "['avisos'][1]['titulo']")"
confere "aviso abre a aba de prazos do processo" "/#/processos/$PA/prazos" "$(echo "$AG" | campo "['avisos'][1]['url']")"
confere "aviso sem nome de parte, com número do processo" 1 "$(echo "$AG" | campo "['avisos'][1]['texto']" | grep -c '0719289-69.2025.8.07.0020')"
ZH=$(c -H "$A" $B/api/processos/$PA/prazos | python3 -c "import sys,json; print([z['id'] for z in json.load(sys.stdin)['prazos'] if z['descricao']=='Teste 0'][0])")
c -o /dev/null -X POST -H "$A" $B/api/prazos/$ZH/concluir
confere "prazo concluído para de avisar" 4 "$(c -H "$A" $B/api/avisos/agora | campo "['total']")"
Z5=$(c -H "$A" $B/api/processos/$PA/prazos | python3 -c "import sys,json; print([z['id'] for z in json.load(sys.stdin)['prazos'] if z['descricao']=='Teste 5'][0])")
c -o /dev/null -X POST -H "$A" -H "$J" -d "{\"modo\":\"data\",\"nova_data\":\"$(d 7)\",\"motivo\":\"teste\"}" $B/api/prazos/$Z5/prorrogar
: > /tmp/receptor.jsonl; c -o /dev/null "$B/cdn-cgi/handler/scheduled?cron=*/15+*+*+*+*"; sleep 2
confere "prazo prorrogado para daqui a 7 dias ganha o aviso novo" 2 "$(wc -l < /tmp/receptor.jsonl | tr -d ' ')"
confere "aviso de teste" 200 "$(cod -X POST -H "$A" $B/api/avisos/teste)"
confere "teste aparece no topo" "Avisos ligados" "$(c -H "$A" $B/api/avisos/agora | campo "['avisos'][0]['titulo']")"
confere "calendário começa desligado" None "$(c -H "$A" $B/api/calendario | campo "['caminho']")"
CAM=$(c -X POST -H "$A" $B/api/calendario/novo | campo "['caminho']")
ICS=$(c "$B$CAM")
confere "calendário abre sem login, pelo código" 1 "$(echo "$ICS" | grep -c 'BEGIN:VCALENDAR')"
confere "calendário tem os prazos abertos (6)" 6 "$(echo "$ICS" | grep -c 'BEGIN:VEVENT')"
confere "calendário não mostra nomes de partes" 0 "$(echo "$ICS" | grep -ci 'Águas Claras\|autor\|réu')"
confere "código errado não abre o calendário" 404 "$(cod "$B/cal/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.ics")"
CAM2=$(c -X POST -H "$A" $B/api/calendario/novo | campo "['caminho']")
confere "endereço novo derruba o antigo" 404 "$(cod "$B$CAM")"
confere "desligar o calendário" 200 "$(cod -X POST -H "$A" $B/api/calendario/desligar)"
confere "desligado não abre mais" 404 "$(cod "$B$CAM2")"
confere "remover aparelho" 200 "$(cod -X POST -H "$A" -H "$J" -d '{"endpoint":"http://127.0.0.1:8799/push/computador"}' $B/api/avisos/inscricoes/remover)"
confere "sobra 1 aparelho" 1 "$(c -H "$A" $B/api/avisos | campo "['inscricoes'].__len__()")"

echo "Fases (Etapa 5)"
PF=$(c -X POST -H "$A" -H "$J" -d '{"numero_cnj":"5006310-42.2021.8.13.0525","uf":"MG","status":"em_andamento"}' $B/api/processos | campo "['id']")
confere "fases exigem login" 401 "$(cod $B/api/processos/$PF/fases)"
confere "processo novo tem 6 fases" 6 "$(c -H "$A" $B/api/processos/$PF/fases | python3 -c "import sys,json; print(len(json.load(sys.stdin)['fases']))")"
confere "cadastrar já marca Nomeação e Aceitação/Honorários como feitas" "nomeacao:feita aceitacao_honorarios:feita elaboracao_laudo:pendente entrega_laudo:pendente pos_laudo:pendente pagamento_honorarios:pendente" "$(c -H "$A" $B/api/processos/$PF/fases | python3 -c "import sys,json; print(' '.join(f['fase']+':'+f['situacao'] for f in json.load(sys.stdin)['fases']))")"
confere "sem datas no cadastro, as fases ficam sem data" "None None" "$(c -H "$A" $B/api/processos/$PF/fases | python3 -c "import sys,json; f=json.load(sys.stdin)['fases']; print(f[0]['data'], f[1]['data'])")"
confere "ordem começa em Nomeação" nomeacao "$(c -H "$A" $B/api/processos/$PF/fases | campo "['fases'][0]['fase']")"
confere "fase inexistente" 404 "$(cod -X PUT -H "$A" -H "$J" -d '{"situacao":"feita"}' $B/api/processos/$PF/fases/inventada)"
confere "situação inválida" 400 "$(cod -X PUT -H "$A" -H "$J" -d '{"situacao":"talvez"}' $B/api/processos/$PF/fases/nomeacao)"
confere "data no futuro é recusada" 400 "$(cod -X PUT -H "$A" -H "$J" -d '{"situacao":"feita","data":"2099-01-01"}' $B/api/processos/$PF/fases/nomeacao)"
confere "marcar feita sem data usa hoje" "$(TZ=America/Sao_Paulo date +%F)" "$(c -X PUT -H "$A" -H "$J" -d '{"situacao":"feita"}' $B/api/processos/$PF/fases/nomeacao >/dev/null; c -H "$A" $B/api/processos/$PF/fases | campo "['fases'][0]['data']")"
c -o /dev/null -X PUT -H "$A" -H "$J" -d '{"situacao":"feita","data":"2026-11-02"}' $B/api/processos/$PF/fases/aceitacao_honorarios
c -o /dev/null -X PUT -H "$A" -H "$J" -d '{"situacao":"nao_se_aplica","observacao":"Sem diligências externas"}' $B/api/processos/$PF/fases/elaboracao_laudo
confere "progresso: 2 feitas de 5 que se aplicam" "2/5" "$(c -H "$A" $B/api/processos/$PF/fases | python3 -c "import sys,json; p=json.load(sys.stdin)['progresso']; print(f\"{p['feitas']}/{p['aplicaveis']}\")")"
confere "progresso aparece na página do processo" 40 "$(c -H "$A" $B/api/processos/$PF | campo "['fases']['pct']")"
confere "observação guardada" "Sem diligências externas" "$(c -H "$A" $B/api/processos/$PF/fases | campo "['fases'][2]['observacao']")"
confere "salvar igual não polui o histórico" False "$(c -X PUT -H "$A" -H "$J" -d '{"situacao":"feita","data":"2026-11-02"}' $B/api/processos/$PF/fases/aceitacao_honorarios | campo "['mudou']")"
confere "voltar para pendente" 1 "$(c -X PUT -H "$A" -H "$J" -d '{"situacao":"pendente"}' $B/api/processos/$PF/fases/aceitacao_honorarios >/dev/null; c -H "$A" $B/api/processos/$PF/fases | python3 -c "import sys,json; print(int(json.load(sys.stdin)['fases'][1]['data'] is None))")"
confere "histórico do processo registra as fases" 4 "$(c -H "$A" $B/api/processos/$PF | python3 -c "import sys,json; print(sum(h['acao']=='fase' for h in json.load(sys.stdin)['historico']))")"
PD=$(c -X POST -H "$A" -H "$J" -d '{"numero_cnj":"0700001-61.2026.8.07.0001","uf":"DF","data_nomeacao":"2026-11-03","data_aceitacao":"2026-11-10","status":"em_andamento"}' $B/api/processos | campo "['id']")
confere "datas do cadastro entram nas fases" "2026-11-03 2026-11-10" "$(c -H "$A" $B/api/processos/$PD/fases | python3 -c "import sys,json; f=json.load(sys.stdin)['fases']; print(f[0]['data'], f[1]['data'])")"
c -o /dev/null -X PUT -H "$A" -H "$J" -d '{"situacao":"feita","data":"2026-11-04"}' $B/api/processos/$PD/fases/nomeacao
c -o /dev/null -X PUT -H "$A" -H "$J" -d '{"numero_cnj":"0700001-61.2026.8.07.0001","uf":"DF","data_nomeacao":"2026-11-02","data_aceitacao":"2026-11-12","status":"em_andamento"}' $B/api/processos/$PD
confere "mudar a data de aceitação no cadastro atualiza a fase; data ajustada à mão na fase é mantida" "2026-11-04 2026-11-12" "$(c -H "$A" $B/api/processos/$PD/fases | python3 -c "import sys,json; f=json.load(sys.stdin)['fases']; print(f[0]['data'], f[1]['data'])")"
c -o /dev/null -X DELETE -H "$A" -H "$J" -d '{"confirmacao":"07000016120268070001"}' $B/api/processos/$PD
confere "fases antigas não existem mais" 404 "$(cod -X PUT -H "$A" -H "$J" -d '{"situacao":"feita"}' $B/api/processos/$PF/fases/diligencias)"
confere "excluir o processo apaga as fases" 0 "$(c -o /dev/null -X DELETE -H "$A" -H "$J" -d '{"confirmacao":"50063104220218130525"}' $B/api/processos/$PF; sql "SELECT COUNT(*) AS n FROM fases WHERE processo_id = $PF" | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')"

echo "Financeiro (Etapa 6)"
PG=$(c -X POST -H "$A" -H "$J" -d '{"numero_cnj":"0721277-22.2024.8.07.0001","uf":"DF","tribunal":"TJDFT","status":"em_andamento"}' $B/api/processos | campo "['id']")
confere "financeiro exige login" 401 "$(cod $B/api/processos/$PG/financeiro)"
confere "sem honorários, pendente fica vazio" None "$(c -H "$A" $B/api/processos/$PG/financeiro | campo "['resumo']['pendente']")"
confere "tipo de honorário inválido" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"tipo":"chute","data":"2026-09-01","valor_centavos":100}' $B/api/processos/$PG/honorarios)"
confere "proposta 300 h × R$ 460" 201 "$(cod -X POST -H "$A" -H "$J" -d '{"tipo":"proposto","data":"2026-09-01","horas":300,"valor_hora_centavos":46000,"valor_centavos":13800000}' $B/api/processos/$PG/honorarios)"
confere "proposta revisada 246 h × R$ 400" 201 "$(cod -X POST -H "$A" -H "$J" -d '{"tipo":"proposto","data":"2026-09-20","horas":246,"valor_hora_centavos":40000,"valor_centavos":9840000,"observacao":"Após impugnação"}' $B/api/processos/$PG/honorarios)"
confere "proposta vigente é a mais recente (R$ 98.400)" 9840000 "$(c -H "$A" $B/api/processos/$PG/financeiro | campo "['resumo']['proposto']")"
confere "arbitrado R$ 98.400" 201 "$(cod -X POST -H "$A" -H "$J" -d '{"tipo":"arbitrado","data":"2026-10-01","valor_centavos":9840000}' $B/api/processos/$PG/honorarios)"
confere "4 parcelas de R$ 24.600 a partir de 10/10" 201 "$(cod -X POST -H "$A" -H "$J" -d '{"quantidade":4,"primeiro_vencimento":"2026-10-10","valor_total_centavos":9840000}' $B/api/processos/$PG/parcelas)"
confere "4ª parcela vence em 10/01/2027" 2027-01-10 "$(c -H "$A" $B/api/processos/$PG/financeiro | campo "['parcelas'][3]['vencimento']")"
P1=$(c -H "$A" $B/api/processos/$PG/financeiro | campo "['parcelas'][0]['id']")
P2=$(c -H "$A" $B/api/processos/$PG/financeiro | campo "['parcelas'][1]['id']")
confere "recebimento com data futura é recusado" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"data":"2099-01-01","bruto_centavos":100,"origem":"alvara"}' $B/api/processos/$PG/recebimentos)"
confere "retenções acima do bruto são recusadas" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"data":"2026-10-15","bruto_centavos":100,"ir_centavos":200,"origem":"alvara"}' $B/api/processos/$PG/recebimentos)"
confere "adiantamento da 1ª parcela" 201 "$(cod -X POST -H "$A" -H "$J" -d "{\"data\":\"2026-10-15\",\"bruto_centavos\":2460000,\"origem\":\"alvara\",\"adiantamento\":true,\"parcela_id\":$P1}" $B/api/processos/$PG/recebimentos)"
confere "a mesma parcela não pode ser paga duas vezes" 409 "$(cod -X POST -H "$A" -H "$J" -d "{\"data\":\"2026-10-16\",\"bruto_centavos\":100,\"origem\":\"alvara\",\"parcela_id\":$P1}" $B/api/processos/$PG/recebimentos)"
confere "2ª parcela com IR R$ 3.690 e ISS R$ 1.230" 201 "$(cod -X POST -H "$A" -H "$J" -d "{\"data\":\"2026-11-12\",\"bruto_centavos\":2460000,\"ir_centavos\":369000,\"iss_centavos\":123000,\"origem\":\"alvara\",\"parcela_id\":$P2}" $B/api/processos/$PG/recebimentos)"
F=$(c -H "$A" $B/api/processos/$PG/financeiro)
confere "recebido bruto R$ 49.200" 4920000 "$(echo "$F" | campo "['resumo']['recebido_bruto']")"
confere "retenções R$ 4.920" 492000 "$(echo "$F" | campo "['resumo']['retencoes']")"
confere "líquido R$ 44.280" 4428000 "$(echo "$F" | campo "['resumo']['recebido_liquido']")"
confere "adiantado R$ 24.600" 2460000 "$(echo "$F" | campo "['resumo']['adiantado']")"
confere "pendente R$ 49.200" 4920000 "$(echo "$F" | campo "['resumo']['pendente']")"
confere "parcela 1 aparece como paga" 2026-10-15 "$(echo "$F" | campo "['parcelas'][0]['paga_em']")"
confere "parcela com recebimento não pode ser apagada" 409 "$(cod -X DELETE -H "$A" $B/api/parcelas/$P1)"
confere "baixa maior que o pendente é recusada" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"motivo":"teste","valor_centavos":9999999}' $B/api/processos/$PG/baixas)"
confere "baixa sem motivo é recusada" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"valor_centavos":1000000}' $B/api/processos/$PG/baixas)"
confere "baixa de R$ 10.000 com motivo" 201 "$(cod -X POST -H "$A" -H "$J" -d '{"motivo":"Acordo entre as partes","valor_centavos":1000000}' $B/api/processos/$PG/baixas)"
confere "pendente cai para R$ 39.200" 3920000 "$(c -H "$A" $B/api/processos/$PG/financeiro | campo "['resumo']['pendente']")"
BX=$(c -H "$A" $B/api/processos/$PG/financeiro | campo "['baixas'][0]['id']")
confere "desfazer a baixa" 200 "$(cod -X DELETE -H "$A" $B/api/baixas/$BX)"
confere "pendente volta para R$ 49.200" 4920000 "$(c -H "$A" $B/api/processos/$PG/financeiro | campo "['resumo']['pendente']")"
G=$(c -H "$A" "$B/api/financeiro?ano=2026")
confere "receita bruta de 2026: R$ 49.200" 4920000 "$(echo "$G" | campo "['total']['bruto']")"
confere "receita líquida de 2026: R$ 44.280" 4428000 "$(echo "$G" | campo "['total']['liquido']")"
confere "novembro: R$ 24.600 bruto" 2460000 "$(echo "$G" | python3 -c "import sys,json; print([m['bruto'] for m in json.load(sys.stdin)['meses'] if m['mes']=='11'][0])")"
confere "receita por estado (DF)" DF "$(echo "$G" | campo "['por_uf'][0]['chave']")"
confere "pendentes por processo: R$ 49.200" 4920000 "$(echo "$G" | campo "['total_pendente']")"
confere "próxima parcela em aberto é a 3ª" 3 "$(echo "$G" | campo "['pendentes'][0]['proxima_parcela']['numero']")"
confere "2025 sem receita" 0 "$(c -H "$A" "$B/api/financeiro?ano=2025" | campo "['total']['bruto']")"
confere "histórico registra o financeiro" 1 "$(c -H "$A" $B/api/processos/$PG | python3 -c "import sys,json; print(int(sum(h['acao']=='financeiro' for h in json.load(sys.stdin)['historico'])>=8))")"
confere "excluir o processo apaga o financeiro" 0 "$(c -o /dev/null -X DELETE -H "$A" -H "$J" -d '{"confirmacao":"07212772220248070001"}' $B/api/processos/$PG; sql "SELECT (SELECT COUNT(*) FROM recebimentos)+(SELECT COUNT(*) FROM parcelas)+(SELECT COUNT(*) FROM honorarios_valores)+(SELECT COUNT(*) FROM baixas) AS n" | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')"

echo "Painel (Etapa 7)"
confere "painel exige login" 401 "$(cod $B/api/painel)"
PN=$(c -H "$A" $B/api/painel)
confere "painel responde com os cartões" 1 "$(echo "$PN" | python3 -c "import sys,json; d=json.load(sys.stdin); print(int(all(k in d for k in ['ativos','prazos_proximos','prazos_vencidos','honorarios_pendentes','receita_mes','por_status','por_uf','proximos_prazos','andamento','para_conferir'])))")"
confere "painel conta os processos ativos" "$(sql "SELECT COUNT(*) AS n FROM processos WHERE status NOT IN ('concluido','encerrado_sem_laudo')" | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')" "$(echo "$PN" | campo "['ativos']")"
confere "prazos dos próximos 7 dias batem com o banco" "$(sql "SELECT COUNT(*) AS n FROM prazos WHERE concluido_em IS NULL AND vencimento >= '$(TZ=America/Sao_Paulo date +%F)' AND vencimento <= '$(TZ=America/Sao_Paulo date -d '+7 day' +%F)'" | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')" "$(echo "$PN" | campo "['prazos_proximos']")"

echo "Cadastro automático (Etapa 8)"
IMP='{"versao":1,"processo":{"numero_cnj":"5552538-38.2024.8.09.0100","comarca":"Luziânia","vara":"2ª Vara Cível","tipo_pericia":"Liquidação/cumprimento de sentença","juiz":"Juiz Fictício","data_nomeacao":"2026-10-20","partes":[{"polo":"autor","nome":"Autora Fictícia"},{"polo":"reu","nome":"Banco Fictício S.A."}],"advogados":[{"nome":"Dr. Advogado Fictício","oab":"GO 1234","polo":"reu"}]},"prazos":[{"tipo":"proposta_honorarios","forma":"uteis","data_inicio":"2026-10-28","dias":5}],"observacao":"Análise inicial: 10 itens entregues."}'
sql "INSERT INTO importacoes (origem, dados) VALUES ('claude', '$(echo "$IMP" | sed "s/'/''/g")')" >/dev/null
c -o /dev/null -H "$A" $B/api/painel
confere "importação gravada pelo Claude vira processo" importado "$(sql "SELECT situacao FROM importacoes ORDER BY id DESC LIMIT 1" | grep -o '"situacao": "[a-z]*"' | cut -d'"' -f4)"
PI=$(sql "SELECT processo_id FROM importacoes ORDER BY id DESC LIMIT 1" | grep -o '"processo_id": [0-9]*' | grep -o '[0-9]*$')
DI=$(c -H "$A" $B/api/processos/$PI)
confere "estado e tribunal saem do número (GO / TJGO)" "GO TJGO" "$(echo "$DI" | python3 -c "import sys,json; p=json.load(sys.stdin)['processo']; print(p['uf'], p['tribunal'])")"
confere "chega marcado para conferir" "analise None" "$(echo "$DI" | python3 -c "import sys,json; p=json.load(sys.stdin)['processo']; print(p['origem'], p['conferido_em'])")"
confere "status padrão: aguardando aceite" aguardando_aceite "$(echo "$DI" | campo "['processo']['status']")"
confere "tipo de perícia ligado pelo nome" "Liquidação/cumprimento de sentença" "$(echo "$DI" | campo "['processo']['tipo_pericia']")"
confere "partes e advogado vieram" "2 1" "$(echo "$DI" | python3 -c "import sys,json; p=json.load(sys.stdin)['processo']; print(len(p['partes']), len(p['advogados']))")"
confere "observação virou anotação" "Análise inicial: 10 itens entregues." "$(echo "$DI" | campo "['anotacoes'][0]['texto']")"
confere "prazo calculado pelas regras do app (5 dias úteis desde 28/10/2026 = 05/11/2026)" 2026-11-05 "$(c -H "$A" $B/api/processos/$PI/prazos | campo "['prazos'][0]['vencimento']")"
confere "processo da análise também entra com Nomeação (data da nomeação) e Aceitação/Honorários feitas" "feita 2026-10-20 feita None" "$(c -H "$A" $B/api/processos/$PI/fases | python3 -c "import sys,json; f=json.load(sys.stdin)['fases']; print(f[0]['situacao'], f[0]['data'], f[1]['situacao'], f[1]['data'])")"
confere "aparece no painel para conferir" 1 "$(c -H "$A" $B/api/painel | python3 -c "import sys,json; print(sum(1 for x in json.load(sys.stdin)['para_conferir'] if x['id']==$PI))")"
confere "colar o mesmo número de novo é recusado" 400 "$(cod -X POST -H "$A" -H "$J" -d "{\"codigo\":$(echo "$IMP" | python3 -c 'import sys,json; print(json.dumps(sys.stdin.read()))')}" $B/api/importacoes)"
RUIM='{"versao":1,"processo":{"numero_cnj":"0711778-19.2026.8.07.0009","partes":[]},"prazos":[{"tipo":"aceite","forma":"uteis","data_inicio":"2026-11-02","dias":999}]}'
confere "prazo inválido: nada é gravado" 400 "$(cod -X POST -H "$A" -H "$J" -d "{\"codigo\":$(echo "$RUIM" | python3 -c 'import sys,json; print(json.dumps(sys.stdin.read()))')}" $B/api/importacoes)"
confere "nem o processo do código com erro" 0 "$(sql "SELECT COUNT(*) AS n FROM processos WHERE numero_cnj = '07117781920268070009'" | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')"
confere "código que não é JSON é recusado" 400 "$(cod -X POST -H "$A" -H "$J" -d '{"codigo":"isto não é json"}' $B/api/importacoes)"
BOM='{"versao":1,"processo":{"numero_cnj":"0711778-19.2026.8.07.0009","status":"em_andamento","partes":[{"polo":"autor","nome":"Condomínio Fictício"}]},"prazos":[]}'
confere "código colado correto é importado" importado "$(c -X POST -H "$A" -H "$J" -d "{\"codigo\":$(echo "$BOM" | python3 -c 'import sys,json; print(json.dumps(sys.stdin.read()))')}" $B/api/importacoes | campo "['situacao']")"
confere "erro de código colado não fica guardado (ela já viu na tela)" 0 "$(c -H "$A" $B/api/importacoes | python3 -c "import sys,json; print(sum(i['situacao']=='erro' for i in json.load(sys.stdin)['importacoes']))")"
sql "INSERT INTO importacoes (origem, dados) VALUES ('claude', '$(echo "$RUIM" | sed "s/'/''/g")')" >/dev/null
PE=$(c -H "$A" $B/api/painel)
confere "cadastro do Claude com erro aparece no painel" 1 "$(echo "$PE" | python3 -c "import sys,json; print(len(json.load(sys.stdin)['importacoes_com_erro']))")"
confere "e na lista de importações, com o motivo" 1 "$(c -H "$A" $B/api/importacoes | python3 -c "import sys,json; print(sum(1 for i in json.load(sys.stdin)['importacoes'] if i['situacao']=='erro' and len(i['erro'] or '')>10))")"
IE=$(sql "SELECT id FROM importacoes WHERE situacao='erro'" | grep -o '"id": [0-9]*' | grep -o '[0-9]*$' | head -1)
c -o /dev/null -X POST -H "$A" $B/api/importacoes/$IE/descartar
confere "descartar tira o aviso do painel" 0 "$(c -H "$A" $B/api/painel | python3 -c "import sys,json; print(len(json.load(sys.stdin)['importacoes_com_erro']))")"
confere "painel mostra no máximo 5 prazos" 1 "$(echo "$PE" | python3 -c "import sys,json; print(int(len(json.load(sys.stdin)['proximos_prazos'])<=5))")"
confere "conferir tira o selo" 1 "$(c -o /dev/null -X POST -H "$A" $B/api/processos/$PI/conferido; c -H "$A" $B/api/processos/$PI | python3 -c "import sys,json; print(int(json.load(sys.stdin)['processo']['conferido_em'] is not None))")"

echo "Cópia de segurança (Etapa 9)"
CP=$(c -H "$A" $B/api/copia)
confere "cópia traz os processos" 1 "$(echo "$CP" | python3 -c "import sys,json; print(int(len(json.load(sys.stdin)['processos'])>=2))")"
confere "cópia não leva senha nem sessões" 0 "$(echo "$CP" | grep -c 'senha_hash\|pbkdf2\|"sessoes"\|avisos_vapid\|calendario_token')"
confere "cópia vem como arquivo para baixar" 1 "$(c -D - -o /dev/null -H "$A" $B/api/copia | grep -ci 'content-disposition: attachment; filename="pericias-copia-')"
confere "cópia exige login" 401 "$(cod $B/api/copia)"

echo "Renovação automática do login"
sql "UPDATE sessoes SET ultimo_uso_em = '2026-01-01T00:00:00Z', expira_em = strftime('%Y-%m-%dT%H:%M:%SZ','now','+5 days')" >/dev/null
c -o /dev/null -H "$A" $B/api/avisos/agora
confere "consulta do aviso no celular não renova o login" 0 "$(sql "SELECT COUNT(*) AS n FROM sessoes WHERE expira_em > strftime('%Y-%m-%dT%H:%M:%SZ','now','+6 days')" | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')"
sql "UPDATE sessoes SET ultimo_uso_em = '2026-01-01T00:00:00Z'" >/dev/null
RC=$(c -D - -o /dev/null -H "$A" $B/api/auth/eu | grep -i '^set-cookie' | tr -d '\r')
confere "usar o app renova o cookie por 30 dias" 1 "$(echo "$RC" | grep -c 'Max-Age=2592000')"
confere "usar o app renova a sessão no banco (mais de 29 dias)" 1 "$(sql "SELECT COUNT(*) AS n FROM sessoes WHERE expira_em > strftime('%Y-%m-%dT%H:%M:%SZ','now','+29 days')" | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')"
confere "dentro da mesma hora não renova de novo" 0 "$(c -D - -o /dev/null -H "$A" $B/api/auth/eu | grep -ci '^set-cookie')"

echo "Sair"
confere "sair responde ok" 200 "$(cod -X POST -H "$A" $B/api/auth/sair)"
confere "depois de sair a sessão não vale mais" None "$(c -H "$A" $B/api/auth/eu | campo "['usuario']")"
confere "rota protegida volta a exigir login" 401 "$(cod -H "$A" $B/api/processos)"

echo "Proteções das telas"
confere "telas novas (painel e importar) são servidas" "200 200" "$(cod $B/painel.js) $(cod $B/importar.js)"
confere "telas novas entram no modo sem internet" 2 "$(c $B/sw.js | grep -o "'/painel.js'\|'/importar.js'" | wc -l | tr -d ' ')"
H=$(c -D - -o /dev/null $B/)
confere "página tem política de segurança (CSP)" 1 "$(echo "$H" | grep -ci "content-security-policy: default-src 'self'")"
confere "página não pode ser embutida em outro site" 1 "$(echo "$H" | grep -ci 'x-frame-options: DENY')"
confere "API não fica em cache" 1 "$(c -D - -o /dev/null $B/api/auth/eu | grep -ci 'cache-control: no-store')"
confere "atalho (manifest) disponível" 200 "$(cod $B/manifest.webmanifest)"
confere "ícone do iPhone disponível" 200 "$(cod $B/icone-180.png)"

echo
echo "Resultado: $OK ok, $FALHA falha(s)"
[ "$FALHA" = 0 ]
