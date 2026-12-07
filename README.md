# Perícias — aplicativo de gestão

Aplicativo de uso exclusivo da perita Larissa Mendes Henrrique: processos, prazos com avisos, fases da perícia,
honorários e painel. O plano completo está no projeto "Perícias" do Claude (`claude/plano_aplicativo_pericias.md`).

## Como é montado

| Parte | Onde fica | Para que serve |
|---|---|---|
| Servidor | `src/index.ts` | Login e todas as regras (Cloudflare Workers + Hono) |
| Telas | `public/` | O que aparece no iPhone e no computador (Preact, sem etapa de compilação) |
| Regras comuns | `public/comum.js` | Número CNJ (dígito verificador módulo 97), estados e status — usado pelo servidor e pelas telas |
| Banco | `migrations/` | Estrutura do banco `pericias-db` (Cloudflare D1) |

Não há armazenamento de arquivos: o app não recebe arquivos.

## Processos (Etapa 2)

- Número CNJ conferido pelo dígito verificador; na Justiça Estadual o próprio número indica tribunal e estado.
- Um número só pode ser cadastrado uma vez. A lista agrupa por estado, só com os estados que têm processo.
- 9 status: Aguardando aceite, Aguardando honorários, Resposta à impugnação, Em andamento, Aguardando documentos,
  Laudo entregue, Em esclarecimentos, Concluído (encerrado) e Encerrado sem laudo (encerrado).
- Toda alteração fica no histórico do processo, campo a campo (valor antigo → novo), junto com as anotações.
- Excluir exige digitar o número do processo de novo; a exclusão fica registrada em `auditoria`.
- Tipos de perícia: lista editável em Ajustes; tipo em uso não pode ser apagado (só renomeado).
- `origem = 'analise'` e `conferido_em` já existem para o cadastro automático da Etapa 8 (selo "Conferir").

## Prazos (Etapa 3)

- Contagem em `public/comum.js` (a mesma no servidor e nas telas): dias úteis a partir do dia útil seguinte à intimação,
  incluindo o dia do vencimento (arts. 219 e 224 do CPC); dias corridos; ou data certa.
- O app pula sozinho: sábados, domingos, feriados nacionais fixos em lei (Lei 662/1949 com a redação da Lei 10.607/2002;
  Lei 6.802/1980; Lei 14.759/2023, a partir de 2024) e a suspensão de 20/12 a 20/01 (art. 220 do CPC).
  Carnaval, Semana Santa, Corpus Christi, feriados locais e portarias ficam no ajuste à mão (com motivo obrigatório).
  Regra decidida com a Larissa: o app nunca calcula uma data depois da real; na dúvida, só avisa.
- Dias corridos: o app não muda a data nem desconta o recesso; avisa quando o vencimento cai em dia não útil ou o período
  passa por 20/12–20/01.
- Ciência em dia não útil: o app avisa (Lei 11.419/2006, art. 5º, § 2º) e não muda a data sozinho.
- Prorrogação por nova data ou por dias úteis a mais (contados do vencimento atual), sempre com motivo.
- Editar um prazo ajustado ou prorrogado mantém a data em vigor (vem preenchida no ajuste à mão).
- Cada mudança vai para `prazo_eventos` (histórico do prazo) e para `processo_historico` (histórico do processo).

## Avisos (Etapa 4)

- Rotina agendada a cada 15 minutos (`triggers.crons` no `wrangler.jsonc`). Nada sai antes das 10h de Brasília.
- Avisa 7, 3, 1 e 0 dias antes do vencimento e, para prazo vencido e não concluído, uma vez por dia.
  Prazo cadastrado em cima da hora não recebe os avisos de dias que já passaram.
- `avisos_enviados` guarda cada aviso (chave = vencimento + marco, ou vencimento + atraso + dia): nada se repete;
  prorrogar cria marcos novos; concluir para os avisos.
- O aviso vai VAZIO, assinado com a chave do app (VAPID, gerada e guardada em `configuracoes`). O aparelho pergunta a
  `/api/avisos/agora` o que mostrar: nenhum dado de processo passa pelo serviço de notificações (mesmo método da Nova Forma).
  Sem sessão aberta no aparelho, aparece um aviso geral ("Há prazos para conferir hoje").
- Calendário do iPhone: `/cal/<código>.ics`, sem login, só com tipo do prazo e número do processo, alerta às 10h do dia.
  O código pode ser trocado (o antigo para de funcionar) ou desligado em Ajustes.
- Teste local da rotina: `wrangler dev --local --test-scheduled` e `curl http://127.0.0.1:8787/cdn-cgi/handler/scheduled`.

## Fases (Etapa 5)

- As 6 fases (reorganizadas em 07/12/2026, migração 0008) ficam em `public/comum.js` (`FASES`), na ordem do trabalho. Fase sem linha na tabela `fases` está pendente.
- Cadastrar é aceitar a nomeação: Nomeação e Aceitação/Honorários entram feitas no cadastro (manual ou pela análise), com as datas de nomeação e de aceitação do cadastro. Se essas datas mudarem no cadastro, a fase acompanha, a menos que a data tenha sido ajustada à mão na própria fase.
- Situações: pendente, feita (com data, nunca no futuro) ou "não se aplica". Progresso = feitas / fases que se aplicam.
- Fases ligadas a prazos: Aceitação ↔ aceite, Honorários ↔ proposta de honorários, Entrega ↔ entrega do laudo,
  Pós-laudo ↔ esclarecimentos. Ao concluir um, a tela PERGUNTA se conclui o outro; o servidor nunca faz isso sozinho.
- Cada mudança vai para o histórico do processo (`processo_historico`, ação `fase`).

## Financeiro (Etapa 6)

- Valores em centavos (inteiros). Conversão e formatação em `public/comum.js` (`paraCentavos`, `reais`).
- Honorários proposto, arbitrado e contratado: cada registro fica guardado; o vigente de cada tipo é o mais recente.
  Horas × valor da hora preenche o total, que pode ser mudado.
- Pendente = (arbitrado vigente + contratado vigente) − recebido bruto − baixas. Sem arbitrado nem contratado, não há pendente.
- Recebimentos: bruto, retenções informadas (IR, INSS, ISS, outras; o app não calcula imposto), líquido, origem, marca de
  adiantamento (art. 465, § 4º, do CPC) e ligação opcional com uma parcela (a parcela fica paga).
- Parcelas mensais: divisão em partes iguais, centavos que sobram na última; mês sem o dia usa o último dia do mês.
- "Dar baixa no saldo" (decisão de 29/11/2026): valor que não será recebido, com motivo; sai dos pendentes; pode ser desfeito.
- Sem despesas e reembolsos (decisão de 29/11/2026: o trabalho é todo online).
- Página Financeiro: receita pelo regime de caixa (data do recebimento), por mês, estado e tribunal; pendentes por processo.

## Painel (Etapa 7)

- Tela inicial (`public/painel.js`, `GET /api/painel`): processos ativos, prazos dos próximos 7 dias (com vencidos),
  honorários pendentes, receita recebida no mês (bruta, regime de caixa), os 5 próximos prazos, distribuição por status,
  processos ativos por estado e o andamento das fases dos 6 processos mexidos por último.
- Faixas no topo: avisos desligados neste aparelho; processos vindos da análise ainda não conferidos; cadastros feitos
  pelo Claude que não entraram (últimos 7 dias).

## Cadastro automático pela análise (Etapa 8)

- Regra (decisão da Larissa): o Claude SEMPRE pergunta antes de subir um processo analisado.
- Com o "sim", o Claude grava o processo como JSON na tabela `importacoes` (origem `claude`) pelo conector do Cloudflare.
  O app processa o que estiver pendente a cada 15 minutos e ao abrir o Painel, a lista de processos ou a tela Importar.
- Plano B: o Claude entrega o mesmo JSON como código; a Larissa cola em Processos > Importar da análise (origem `colado`).
- Formato `versao: 1`, descrito em `src/index.ts` (antes de `importarUma`). Passa pelas mesmas conferências do cadastro
  manual (número CNJ com dígito verificador, estado tirado do número, prazos contados pelas regras do app). Com qualquer
  erro, nada é gravado. Número já cadastrado é recusado.
- O processo entra com `origem = 'analise'` e o selo "Veio da análise — conferir" até ela tocar em Conferido.
- Erro de código colado aparece na hora e não fica guardado; erro de cadastro do Claude fica na lista (e no Painel) até
  ser descartado.

## Cópia de segurança (Etapa 9)

- Ajustes > Cópia de segurança (`GET /api/copia`): um arquivo JSON com todas as tabelas de dados. Ficam de fora senha,
  sessões, links de acesso, aparelhos dos avisos e configurações (chaves do app).
- No iPhone o arquivo é preparado e um segundo toque abre a folha de compartilhar (Arquivos, Drive…).
- O D1 também guarda o histórico dos últimos 7 dias (Time Travel), para voltar o banco a um ponto desse período.

## Acesso

- Uma única usuária. O banco recusa uma segunda conta (gatilho `usuario_unico`) e não existe tela de cadastro.
- A senha é criada pela própria usuária num link de primeiro acesso: uso único, 24 horas, só o hash do código fica no
  banco (`convites`). O link tem a forma `/#/acesso/<código>`; o código fica depois do `#` e não chega aos registros do
  servidor.
- Senha guardada com PBKDF2-SHA256 (100.000 rodadas, sal próprio). Mínimo de 8 caracteres, com letras e números.
- Sessão de 30 dias por aparelho, em cookie `lm_sessao` (HttpOnly, Secure, SameSite=Lax); no banco fica só o hash.
  Renovação automática (decisão de 29/11/2026): cada uso do app (conferido no máximo de hora em hora) estende por mais
  30 dias; a consulta do celular ao receber um aviso (`/api/avisos/agora`) não conta como uso.
- 5 senhas erradas bloqueiam novas entradas por 15 minutos. Sessões já abertas continuam valendo.
- Criar a senha (ou uma nova) derruba as sessões abertas e invalida outros links pendentes.
- Esqueceu a senha: `bash scripts/novo-acesso.sh <endereço do app> redefinir_senha` mostra o link e o SQL; o SQL é
  rodado no `pericias-db` pelo conector do Cloudflare e o link vai para a Larissa.
- Toda rota de `/api/*` exige login, menos entrar, sair, "quem sou eu" e o link de acesso.

## Visual

Paleta da logomarca: framboesa `#C5215F` (principal), cinza da logo `#A2A0A1` (só linhas e ícones), rosé `#E7E0E4`
(cartões), grafite `#2B2729` (texto). Modo escuro acompanha o aparelho. O ícone (`public/icone.svg`) é o monograma LM
redesenhado em vetor a partir da logo; `public/logo.png` é a logo completa com fundo transparente.

## Atalhos

- iPhone: Safari → Compartilhar → Adicionar à Tela de Início. O app instalado tem login próprio (entra uma vez).
- Computador: Chrome ou Edge → ícone de instalar na barra de endereço; Safari no Mac → Arquivo → Adicionar ao Dock.
- `public/sw.js` guarda só as telas do app, nunca os dados.

## Publicação

O Cloudflare publica sozinho a cada alteração enviada à branch `main` (Workers Builds, comando `npx wrangler deploy`).
Mudanças na estrutura do banco são aplicadas à parte e ficam registradas em `migrations/`.

## Rodar e testar no computador

```sh
npm install
npx wrangler d1 migrations apply pericias-db --local
npx wrangler d1 execute pericias-db --local --file scripts/seed-local.sql
NO_PROXY=127.0.0.1,localhost npx wrangler dev --local   # abre em http://127.0.0.1:8787
bash scripts/teste-local.sh                              # testes do servidor (banco local recém-criado)
```

`scripts/seed-local.sql` cria dados só para teste. Não use em produção.

## Contas

O app fica nas contas próprias da Larissa: GitHub `larissamendeshenrrique-glitch` e Cloudflare (banco `pericias-db`,
id `207f9f00-c35a-40e7-9baf-5964ccc0156a`). Não tem nenhuma ligação com a Nova Forma.
