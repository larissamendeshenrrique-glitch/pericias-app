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
