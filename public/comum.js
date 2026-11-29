// Perícias — regras compartilhadas entre o servidor e as telas (número CNJ, estados e status).
// Este arquivo é usado pelos dois lados, para que a conferência seja sempre a mesma.

export const UFS = [
  ['AC', 'Acre'], ['AL', 'Alagoas'], ['AP', 'Amapá'], ['AM', 'Amazonas'], ['BA', 'Bahia'], ['CE', 'Ceará'],
  ['DF', 'Distrito Federal'], ['ES', 'Espírito Santo'], ['GO', 'Goiás'], ['MA', 'Maranhão'], ['MT', 'Mato Grosso'],
  ['MS', 'Mato Grosso do Sul'], ['MG', 'Minas Gerais'], ['PA', 'Pará'], ['PB', 'Paraíba'], ['PR', 'Paraná'],
  ['PE', 'Pernambuco'], ['PI', 'Piauí'], ['RJ', 'Rio de Janeiro'], ['RN', 'Rio Grande do Norte'],
  ['RS', 'Rio Grande do Sul'], ['RO', 'Rondônia'], ['RR', 'Roraima'], ['SC', 'Santa Catarina'], ['SE', 'Sergipe'],
  ['SP', 'São Paulo'], ['TO', 'Tocantins'],
];
export const NOME_UF = Object.fromEntries(UFS);

// Na Justiça Estadual (J = 8), o código TR do número CNJ segue a ordem alfabética dos estados por nome
// (Resolução CNJ nº 65/2008): 01 = AC ... 07 = DF ... 09 = GO ... 13 = MG ... 27 = TO.
const UF_POR_TR = UFS.map(([uf]) => uf);

export const STATUS = [
  ['aguardando_aceite', 'Aguardando aceite'],
  ['aguardando_honorarios', 'Aguardando honorários'],
  ['resposta_impugnacao', 'Resposta à impugnação'],
  ['em_andamento', 'Em andamento'],
  ['aguardando_documentos', 'Aguardando documentos'],
  ['laudo_entregue', 'Laudo entregue'],
  ['em_esclarecimentos', 'Em esclarecimentos'],
  ['concluido', 'Concluído'],
  ['encerrado_sem_laudo', 'Encerrado sem laudo'],
];
export const NOME_STATUS = Object.fromEntries(STATUS);
export const STATUS_ENCERRADOS = ['concluido', 'encerrado_sem_laudo'];

export const POLOS = [['autor', 'Autor'], ['reu', 'Réu'], ['terceiro', 'Outro']];
export const NOME_POLO = Object.fromEntries(POLOS);

export const soDigitos = (s) => String(s ?? '').replace(/\D/g, '');

// 0719289-69.2025.8.07.0020 a partir de 20 dígitos
export function formatarCNJ(numero) {
  const d = soDigitos(numero);
  if (d.length !== 20) return String(numero ?? '');
  return `${d.slice(0, 7)}-${d.slice(7, 9)}.${d.slice(9, 13)}.${d.slice(13, 14)}.${d.slice(14, 16)}.${d.slice(16)}`;
}

// Formata enquanto a pessoa digita (aceita colar com ou sem pontuação).
export function mascararCNJ(texto) {
  const d = soDigitos(texto).slice(0, 20);
  const cortes = [7, 9, 13, 14, 16];
  const seps = ['-', '.', '.', '.', '.'];
  let saida = '';
  for (let i = 0; i < d.length; i++) {
    const k = cortes.indexOf(i);
    if (k >= 0) saida += seps[k];
    saida += d[i];
  }
  return saida;
}

// Confere o número pelo dígito verificador (módulo 97, Resolução CNJ nº 65/2008)
// e, quando possível, indica o tribunal e o estado.
export function analisarCNJ(numero) {
  const d = soDigitos(numero);
  if (d.length !== 20) return { valido: false, erro: 'O número CNJ tem 20 dígitos.' };
  const n = d.slice(0, 7), dv = d.slice(7, 9), ano = d.slice(9, 13), j = d.slice(13, 14), tr = d.slice(14, 16), o = d.slice(16);
  const resto = Number(BigInt(n + ano + j + tr + o + dv) % 97n);
  if (resto !== 1) return { valido: false, erro: 'O dígito verificador não confere. Revise o número.' };
  const r = { valido: true, digitos: d, formatado: formatarCNJ(d), ano: Number(ano), segmento: j, uf: null, tribunal: null };
  const codigo = Number(tr);
  if (j === '8' && codigo >= 1 && codigo <= 27) {
    r.uf = UF_POR_TR[codigo - 1];
    r.tribunal = r.uf === 'DF' ? 'TJDFT' : `TJ${r.uf}`;
  } else if (j === '4' && codigo >= 1 && codigo <= 6) {
    r.tribunal = `TRF${codigo}`;
  } else if (j === '5' && codigo >= 1 && codigo <= 24) {
    r.tribunal = `TRT${codigo}`;
  }
  return r;
}

// Sugestões iniciais de tipo de perícia (a lista é editável no app).
export const TIPOS_SUGERIDOS = [
  'Revisional de contrato bancário',
  'Revisional de financiamento imobiliário',
  'Liquidação/cumprimento de sentença',
  'Embargos à execução',
  'Superendividamento',
  'Apuração de haveres/dissolução societária',
];

// ---------- Etapa 3: prazos ----------

export const TIPOS_PRAZO = [
  ['aceite', 'Aceite'],
  ['proposta_honorarios', 'Proposta de honorários'],
  ['entrega_laudo', 'Entrega do laudo'],
  ['esclarecimentos', 'Esclarecimentos'],
  ['outro', 'Outro'],
];
export const NOME_TIPO_PRAZO = Object.fromEntries(TIPOS_PRAZO);
export const FORMAS_CONTAGEM = [
  ['uteis', 'Dias úteis'],
  ['corridos', 'Dias corridos'],
  ['data_certa', 'Data certa'],
];
export const NOME_FORMA = Object.fromEntries(FORMAS_CONTAGEM);

// Datas sempre no formato AAAA-MM-DD; a conta é feita em UTC para não haver erro de fuso.
const paraData = (s) => { const [a, m, d] = s.split('-').map(Number); return new Date(Date.UTC(a, m - 1, d)); };
const deData = (dt) => dt.toISOString().slice(0, 10);
export const dataValida = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && deData(paraData(s)) === s;
export const somarDias = (s, n) => { const d = paraData(s); d.setUTCDate(d.getUTCDate() + n); return deData(d); };
export const diasEntre = (de, ate) => Math.round((paraData(ate) - paraData(de)) / 864e5);
export const DIAS_SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
export const diaSemana = (s) => DIAS_SEMANA[paraData(s).getUTCDay()];
export const dataBR = (s) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '—');
export const dataBRSemana = (s) => (s ? `${diaSemana(s)}, ${dataBR(s)}` : '—');
// "Hoje" sempre pelo horário de Brasília, em qualquer aparelho ou servidor.
export const hojeBR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

// Feriados nacionais fixos em lei federal (conferidos em 29/11/2026):
// Lei 662/1949 com a redação da Lei 10.607/2002; Lei 6.802/1980 (12/10); Lei 14.759/2023 (20/11, a partir de 2024).
// Carnaval, Semana Santa, Corpus Christi, feriados locais e portarias de suspensão NÃO entram: ficam no ajuste à mão.
export const FERIADOS_NACIONAIS = [
  ['01-01', 'Confraternização Universal'],
  ['04-21', 'Tiradentes'],
  ['05-01', 'Dia do Trabalho'],
  ['09-07', 'Independência do Brasil'],
  ['10-12', 'Nossa Senhora Aparecida'],
  ['11-02', 'Finados'],
  ['11-15', 'Proclamação da República'],
  ['11-20', 'Dia Nacional de Zumbi e da Consciência Negra', 2024],
  ['12-25', 'Natal'],
];
export const MOTIVO_RECESSO = 'suspensão de 20/12 a 20/01 (art. 220 do CPC)';

// Por que um dia não conta num prazo em dias úteis (ou null se conta).
export function motivoNaoConta(s) {
  const md = s.slice(5);
  if (md >= '12-20' || md <= '01-20') return MOTIVO_RECESSO;
  const w = paraData(s).getUTCDay();
  if (w === 6) return 'sábado';
  if (w === 0) return 'domingo';
  const f = FERIADOS_NACIONAIS.find(([d, , desde]) => d === md && (!desde || Number(s.slice(0, 4)) >= desde));
  return f ? `feriado nacional: ${f[1]}` : null;
}

// Soma N dias úteis depois de uma data (o dia de partida não conta; arts. 219 e 224 do CPC).
export function somarDiasUteis(partida, n) {
  let d = partida, contados = 0, primeiro = null;
  const pulados = [];
  while (contados < n) {
    d = somarDias(d, 1);
    const m = motivoNaoConta(d);
    if (m) { pulados.push([d, m]); continue; }
    if (!primeiro) primeiro = d;
    contados++;
  }
  return { vencimento: d, primeiro, pulados };
}

// Calcula o vencimento e explica a conta. Nunca empurra a data para depois do que a lei garante:
// quando há dúvida, só avisa.
export function calcularVencimento({ forma, data_inicio, dias, data_certa }) {
  if (!NOME_FORMA[forma]) return { erro: 'Escolha como o prazo é contado.' };
  if (forma === 'data_certa') {
    if (!dataValida(data_certa)) return { erro: 'Informe a data do vencimento.' };
    const m = motivoNaoConta(data_certa);
    return { vencimento: data_certa, alertas: m && m !== MOTIVO_RECESSO ? [`A data cai em dia não útil (${m}).`] : [] };
  }
  if (!dataValida(data_inicio)) return { erro: 'Informe a data da intimação.' };
  const n = Number(dias);
  if (!Number.isInteger(n) || n < 1 || n > 365) return { erro: 'Informe a quantidade de dias (de 1 a 365).' };
  const alertas = [];
  const mi = motivoNaoConta(data_inicio);
  if (mi && mi !== MOTIVO_RECESSO) {
    alertas.push(`A intimação está num dia não útil (${mi}). Se foi a ciência de uma intimação eletrônica, ela vale no primeiro dia útil seguinte (Lei 11.419/2006, art. 5º, § 2º); nesse caso, informe essa data.`);
  }
  if (forma === 'uteis') {
    const r = somarDiasUteis(data_inicio, n);
    return { vencimento: r.vencimento, primeiro: r.primeiro, pulados: r.pulados, alertas };
  }
  const vencimento = somarDias(data_inicio, n);
  const m = motivoNaoConta(vencimento);
  if (m && m !== MOTIVO_RECESSO) alertas.push(`O vencimento cai em dia não útil (${m}). Confira se ele passa para o primeiro dia útil seguinte; o app não mudou a data.`);
  let cruza = false;
  for (let d = somarDias(data_inicio, 1); d <= vencimento && !cruza; d = somarDias(d, 1)) cruza = motivoNaoConta(d) === MOTIVO_RECESSO;
  if (cruza) alertas.push('O período passa pela suspensão de 20/12 a 20/01 (art. 220 do CPC). Confira se o prazo fica suspenso; o app não descontou esses dias.');
  return { vencimento, primeiro: somarDias(data_inicio, 1), pulados: [], alertas };
}

// Resumo legível dos dias que não contaram (para mostrar a memória da contagem).
export function resumoPulados(pulados) {
  const fds = pulados.filter(([, m]) => m === 'sábado' || m === 'domingo').length;
  const recesso = pulados.filter(([, m]) => m === MOTIVO_RECESSO).map(([d]) => d);
  const feriados = pulados.filter(([, m]) => m.startsWith('feriado')).map(([d, m]) => `${dataBR(d)} (${m.replace('feriado nacional: ', '')})`);
  const partes = [];
  if (fds) partes.push(`${fds} dia(s) de fim de semana`);
  if (feriados.length) partes.push(`feriado(s) nacional(is): ${feriados.join(', ')}`);
  if (recesso.length) partes.push(`${recesso.length} dia(s) da suspensão de 20/12 a 20/01 (art. 220 do CPC), de ${dataBR(recesso[0])} a ${dataBR(recesso[recesso.length - 1])}`);
  return partes;
}

// Situação do prazo em relação a hoje (para o selo colorido).
export function situacaoPrazo(vencimento, concluido, hoje = hojeBR()) {
  if (concluido) return { classe: 'concluido', texto: 'Concluído' };
  const n = diasEntre(hoje, vencimento);
  if (n < 0) return { classe: 'vencido', texto: n === -1 ? 'Venceu ontem' : `Vencido há ${-n} dias`, n };
  if (n === 0) return { classe: 'hoje', texto: 'Vence hoje', n };
  if (n === 1) return { classe: 'amanha', texto: 'Amanhã', n };
  if (n <= 3) return { classe: 'ate3', texto: `${n} dias`, n };
  if (n <= 7) return { classe: 'ate7', texto: `${n} dias`, n };
  return { classe: 'longe', texto: `${n} dias`, n };
}

// ---------- Etapa 5: fases da perícia ----------
// As 12 fases, na ordem do trabalho. "prazo" liga a fase ao tipo de prazo correspondente:
// ao concluir um, o app pergunta se quer concluir o outro (nunca conclui sozinho).
export const FASES = [
  { id: 'nomeacao', nome: 'Nomeação', controle: 'Confirmar nomeação' },
  { id: 'aceitacao', nome: 'Aceitação', controle: 'Apresentar manifestação', prazo: 'aceite' },
  { id: 'honorarios', nome: 'Honorários', controle: 'Elaborar proposta', prazo: 'proposta_honorarios' },
  { id: 'planejamento', nome: 'Planejamento', controle: 'Definir procedimentos' },
  { id: 'documentacao', nome: 'Documentação', controle: 'Solicitar documentos' },
  { id: 'diligencias', nome: 'Diligências', controle: 'Registrar solicitações e respostas' },
  { id: 'analise', nome: 'Análise', controle: 'Examinar documentos' },
  { id: 'calculos', nome: 'Cálculos', controle: 'Elaborar memórias de cálculo' },
  { id: 'quesitos', nome: 'Quesitos', controle: 'Responder individualmente' },
  { id: 'laudo', nome: 'Laudo', controle: 'Elaborar e revisar' },
  { id: 'entrega', nome: 'Entrega', controle: 'Protocolar laudo', prazo: 'entrega_laudo' },
  { id: 'pos_laudo', nome: 'Pós-laudo', controle: 'Responder esclarecimentos', prazo: 'esclarecimentos' },
];
export const FASE_POR_ID = Object.fromEntries(FASES.map((f) => [f.id, f]));
export const FASE_DO_PRAZO = Object.fromEntries(FASES.filter((f) => f.prazo).map((f) => [f.prazo, f]));

// Progresso: fases feitas sobre as que se aplicam ao processo.
export function progressoFases(fases) {
  const aplicaveis = fases.filter((f) => f.situacao !== 'nao_se_aplica').length;
  const feitas = fases.filter((f) => f.situacao === 'feita').length;
  return { feitas, aplicaveis, pct: aplicaveis ? Math.round((feitas / aplicaveis) * 100) : 0 };
}

// ---------- Etapa 6: financeiro ----------
// Valores sempre em centavos (número inteiro), para não haver erro de arredondamento.
// Sem despesas e reembolsos, por decisão da Larissa (29/11/2026): o trabalho é todo online.

export const TIPOS_HONORARIO = [['proposto', 'Proposto'], ['arbitrado', 'Arbitrado'], ['contratado', 'Contratado']];
export const NOME_TIPO_HONORARIO = Object.fromEntries(TIPOS_HONORARIO);
export const ORIGENS = [['alvara', 'Alvará / depósito judicial'], ['estado', 'Estado (gratuidade)'], ['parte', 'Parte'], ['outro', 'Outro']];
export const NOME_ORIGEM = Object.fromEntries(ORIGENS);
export const LIMITE_CENTAVOS = 100_000_000_00; // R$ 100 milhões

const fmtReais = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const reais = (centavos) => fmtReais.format((Number(centavos) || 0) / 100);

// "1.234,56" → 123456 · "1234,5" → 123450 · "1234.56" → 123456 · "1.234" → 123400. Inválido → null.
export function paraCentavos(texto) {
  let s = String(texto ?? '').trim().replace(/^R\$\s*/i, '').replace(/\s/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [int, dec = ''] = s.split('.');
  const c = Number(int) * 100 + Number((dec + '00').slice(0, 2));
  return Number.isSafeInteger(c) && c <= LIMITE_CENTAVOS ? c : null;
}
// 123456 → "1.234,56" (para preencher campos)
export const centavosParaTexto = (c) => (c == null ? '' : (c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

// Divide um total em N parcelas iguais; os centavos que sobram vão para a última.
export function dividirParcelas(total, n) {
  const base = Math.floor(total / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? total - base * (n - 1) : base));
}
// Mesmo dia nos meses seguintes; se o mês não tem o dia (ex.: 31), usa o último dia do mês.
export function somarMeses(s, n) {
  const [a, m, d] = s.split('-').map(Number);
  const alvo = new Date(Date.UTC(a, m - 1 + n, 1));
  const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  alvo.setUTCDate(Math.min(d, ultimo));
  return alvo.toISOString().slice(0, 10);
}
export const somaRetencoes = (r) => (r.ir_centavos || 0) + (r.inss_centavos || 0) + (r.iss_centavos || 0) + (r.outras_centavos || 0);
