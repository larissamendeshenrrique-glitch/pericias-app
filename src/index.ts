// Perícias — servidor do aplicativo
// Etapa 1: entrar, sair, link de primeiro acesso e trava de login em todo o resto de /api.
import { Hono } from 'hono';
import type { Context, Next } from 'hono';
// @ts-ignore: arquivo JavaScript compartilhado com as telas
import { analisarCNJ, NOME_UF, NOME_STATUS, NOME_POLO, soDigitos, formatarCNJ, NOME_TIPO_PRAZO, NOME_FORMA,
  calcularVencimento, somarDiasUteis, dataValida, dataBR as dataBRc } from '../public/comum.js';

type Env = { DB: any };
type Usuario = { id: number; nome: string; email: string };
type Ctx = { Bindings: Env; Variables: { u: Usuario } };
type C = Context<Ctx>;

const app = new Hono<Ctx>();

const COOKIE = 'lm_sessao';
const DIAS_SESSAO = 30;
const ITERACOES = 100_000;
const MAX_TENTATIVAS = 5;
const MINUTOS_BLOQUEIO = 15;

// ---------- utilidades ----------

class Erro extends Error {
  constructor(public status: number, mensagem: string) { super(mensagem); }
}
const iso = (d: Date) => d.toISOString().replace(/\.\d+Z$/, 'Z');
const agora = () => iso(new Date());
const daqui = (ms: number) => iso(new Date(Date.now() + ms));
const DIA = 864e5;
const enc = new TextEncoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const deB64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
const sha256 = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))]
    .map((x) => x.toString(16).padStart(2, '0')).join('');
const novoToken = () =>
  b64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function derivar(senha: string, sal: Uint8Array, iteracoes: number) {
  const chave = await crypto.subtle.importKey('raw', enc.encode(senha), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: sal, iterations: iteracoes }, chave, 256);
  return new Uint8Array(bits);
}
async function hashSenha(senha: string) {
  const sal = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITERACOES}$${b64(sal)}$${b64(await derivar(senha, sal, ITERACOES))}`;
}
// Faz o mesmo trabalho mesmo quando não existe senha guardada, para não revelar se o e-mail existe.
async function conferirSenha(senha: string, guardado: string | null) {
  const partes = (guardado ?? '').split('$');
  const valido = partes.length === 4 && partes[0] === 'pbkdf2';
  const sal = valido ? deB64(partes[2]) : new Uint8Array(16);
  const esperado = valido ? deB64(partes[3]) : new Uint8Array(32);
  const calculado = await derivar(senha, sal, valido ? Number(partes[1]) : ITERACOES);
  let dif = valido ? 0 : 1;
  for (let i = 0; i < calculado.length; i++) dif |= calculado[i] ^ (esperado[i] ?? 0);
  return dif === 0;
}
function validarSenha(senha: unknown): string {
  if (typeof senha !== 'string' || senha.length < 8 || !/[A-Za-zÀ-ÿ]/.test(senha) || !/\d/.test(senha)) {
    throw new Erro(400, 'A senha precisa ter pelo menos 8 caracteres, com letras e números.');
  }
  if (senha.length > 200) throw new Erro(400, 'A senha é longa demais.');
  return senha;
}

async function corpo(c: C): Promise<Record<string, any>> {
  try {
    const d = await c.req.json();
    if (d && typeof d === 'object' && !Array.isArray(d)) return d;
  } catch { /* cai no erro abaixo */ }
  throw new Erro(400, 'Dados inválidos.');
}
const ip = (c: C) => c.req.header('CF-Connecting-IP') ?? null;

async function auditar(c: C, acao: string, usuarioId: number | null, detalhes: unknown = null) {
  await c.env.DB.prepare('INSERT INTO auditoria (usuario_id, acao, entidade, entidade_id, detalhes, ip) VALUES (?,?,?,?,?,?)')
    .bind(usuarioId, acao, 'usuario', usuarioId, detalhes ? JSON.stringify(detalhes) : null, ip(c)).run();
}

// ---------- sessão ----------

function cookieSessao(token: string, segundos: number) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${segundos}`;
}
async function abrirSessao(c: C, usuarioId: number) {
  const token = novoToken();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO sessoes (id, usuario_id, expira_em, ultimo_uso_em, ip, user_agent) VALUES (?,?,?,?,?,?)')
      .bind(await sha256(token), usuarioId, daqui(DIAS_SESSAO * DIA), agora(), ip(c),
        (c.req.header('User-Agent') ?? '').slice(0, 300)),
    c.env.DB.prepare('UPDATE usuarios SET ultimo_acesso_em = ?, tentativas_falhas = 0, bloqueado_ate = NULL WHERE id = ?')
      .bind(agora(), usuarioId),
    c.env.DB.prepare('DELETE FROM sessoes WHERE expira_em < ?').bind(agora()),
  ]);
  c.header('Set-Cookie', cookieSessao(token, DIAS_SESSAO * 86400));
}
function tokenDoCookie(c: C) {
  const m = (c.req.header('Cookie') ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? m[1] : null;
}
async function carregarUsuario(c: C): Promise<Usuario | null> {
  const token = tokenDoCookie(c);
  if (!token) return null;
  const id = await sha256(token);
  const r = await c.env.DB.prepare(
    `SELECT u.id, u.nome, u.email, s.ultimo_uso_em
       FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
      WHERE s.id = ? AND s.expira_em > ? AND u.ativo = 1`).bind(id, agora()).first();
  if (!r) return null;
  if (!r.ultimo_uso_em || Date.now() - Date.parse(r.ultimo_uso_em) > 36e5) {
    await c.env.DB.prepare('UPDATE sessoes SET ultimo_uso_em = ? WHERE id = ?').bind(agora(), id).run();
  }
  return { id: r.id, nome: r.nome, email: r.email };
}
const exigirLogin = async (c: C, next: Next) => {
  const u = await carregarUsuario(c);
  if (!u) return c.json({ erro: 'Entre para continuar.' }, 401);
  c.set('u', u);
  await next();
};

// ---------- proteções gerais ----------

app.onError((e, c) => {
  if (e instanceof Erro) return c.json({ erro: e.message, ...((e as any).existente ? { existente: (e as any).existente } : {}) }, e.status as any);
  console.error(e);
  return c.json({ erro: 'Algo deu errado do nosso lado. Tente de novo em instantes.' }, 500);
});

app.use('*', async (c, next) => {
  // Alterações só são aceitas quando partem do próprio aplicativo.
  if (!['GET', 'HEAD'].includes(c.req.method)) {
    const origem = c.req.header('Origin');
    let outroSite = false;
    try { outroSite = !!origem && new URL(origem).host !== new URL(c.req.url).host; } catch { outroSite = true; }
    if (outroSite) return c.json({ erro: 'Origem não permitida.' }, 403);
  }
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Frame-Options', 'DENY');
  c.header('Cache-Control', 'no-store');
});

// ---------- entrar, sair e primeiro acesso (sem login) ----------

app.post('/api/auth/entrar', async (c) => {
  const d = await corpo(c);
  const email = String(d.email ?? '').trim().toLowerCase();
  const senha = String(d.senha ?? '');
  if (!email || !senha) throw new Erro(400, 'Informe e-mail e senha.');
  if (email.length > 200 || senha.length > 200) throw new Erro(401, 'E-mail ou senha incorretos.');
  const u = await c.env.DB.prepare(
    'SELECT id, senha_hash, ativo, tentativas_falhas, bloqueado_ate FROM usuarios WHERE email = ?').bind(email).first();
  if (u?.bloqueado_ate && u.bloqueado_ate > agora()) {
    throw new Erro(429, `Muitas tentativas. Aguarde ${MINUTOS_BLOQUEIO} minutos e tente de novo.`);
  }
  const ok = await conferirSenha(senha, u?.ativo ? u.senha_hash : null);
  if (!ok) {
    if (u) {
      const tentativas = (u.tentativas_falhas ?? 0) + 1;
      const bloquear = tentativas >= MAX_TENTATIVAS;
      await c.env.DB.prepare('UPDATE usuarios SET tentativas_falhas = ?, bloqueado_ate = ? WHERE id = ?')
        .bind(bloquear ? 0 : tentativas, bloquear ? daqui(MINUTOS_BLOQUEIO * 6e4) : null, u.id).run();
      await auditar(c, bloquear ? 'login_bloqueado' : 'login_recusado', u.id);
    }
    throw new Erro(401, 'E-mail ou senha incorretos.');
  }
  await abrirSessao(c, u.id);
  await auditar(c, 'login', u.id);
  return c.json({ ok: true });
});

app.post('/api/auth/sair', async (c) => {
  const token = tokenDoCookie(c);
  if (token) await c.env.DB.prepare('DELETE FROM sessoes WHERE id = ?').bind(await sha256(token)).run();
  c.header('Set-Cookie', cookieSessao('', 0));
  return c.json({ ok: true });
});

app.get('/api/auth/eu', async (c) => {
  const u = await carregarUsuario(c);
  return c.json({ usuario: u ? { nome: u.nome, email: u.email } : null });
});

async function buscarConvite(c: C, token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw new Erro(404, 'Este link não vale mais. Peça um novo ao Claude.');
  const r = await c.env.DB.prepare(
    `SELECT v.id, v.usuario_id, v.tipo, u.nome, u.email
       FROM convites v JOIN usuarios u ON u.id = v.usuario_id
      WHERE v.token_hash = ? AND v.usado_em IS NULL AND v.expira_em > ? AND u.ativo = 1`)
    .bind(await sha256(token), agora()).first();
  if (!r) throw new Erro(404, 'Este link não vale mais. Peça um novo ao Claude.');
  return r;
}
app.get('/api/acesso/:token', async (c) => {
  const v = await buscarConvite(c, c.req.param('token'));
  return c.json({ nome: v.nome, email: v.email, tipo: v.tipo });
});
app.post('/api/acesso/:token', async (c) => {
  const v = await buscarConvite(c, c.req.param('token'));
  const senha = validarSenha((await corpo(c)).senha);
  // Nova senha derruba as sessões abertas em outros aparelhos e invalida qualquer outro link pendente.
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE usuarios SET senha_hash = ?, senha_definida_em = ?, tentativas_falhas = 0, bloqueado_ate = NULL WHERE id = ?')
      .bind(await hashSenha(senha), agora(), v.usuario_id),
    c.env.DB.prepare('UPDATE convites SET usado_em = ? WHERE usuario_id = ? AND usado_em IS NULL')
      .bind(agora(), v.usuario_id),
    c.env.DB.prepare('DELETE FROM sessoes WHERE usuario_id = ?').bind(v.usuario_id),
  ]);
  await abrirSessao(c, v.usuario_id);
  await auditar(c, 'senha_definida', v.usuario_id, { tipo: v.tipo });
  return c.json({ ok: true });
});

// ---------- daqui para baixo, tudo exige login ----------

app.use('/api/*', exigirLogin);

// ---------- Etapa 2: processos ----------

const LIMITE = { curto: 120, medio: 200, longo: 4000, linhas: 30 };
function texto(v: unknown, campo: string, max = LIMITE.medio, obrigatorio = false): string | null {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : v == null ? '' : String(v).trim();
  if (!s) {
    if (obrigatorio) throw new Erro(400, `Preencha: ${campo}.`);
    return null;
  }
  if (s.length > max) throw new Erro(400, `${campo}: texto longo demais (máximo ${max} caracteres).`);
  return s;
}
function dataISO(v: unknown, campo: string): string | null {
  if (v == null || v === '') return null;
  const s = String(v);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  if (!m || !d || d.getUTCDate() !== +m[3] || +m[1] < 1990 || +m[1] > 2100) throw new Erro(400, `${campo}: data inválida.`);
  return s;
}
const idNum = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new Erro(404, 'Processo não encontrado.');
  return n;
};
const dataBR = (s: string | null) => (s ? s.split('-').reverse().join('/') : '—');

async function validarProcesso(c: C, d: Record<string, any>) {
  const cnj = analisarCNJ(d.numero_cnj);
  if (!cnj.valido) throw new Erro(400, `Número do processo: ${cnj.erro}`);
  const uf = String(d.uf ?? '').toUpperCase();
  if (!NOME_UF[uf]) throw new Erro(400, 'Escolha o estado do processo.');
  const status = String(d.status ?? '');
  if (!NOME_STATUS[status]) throw new Erro(400, 'Escolha o status do processo.');
  let tipo: number | null = null;
  if (d.tipo_pericia_id != null && d.tipo_pericia_id !== '') {
    tipo = Number(d.tipo_pericia_id);
    const existe = Number.isInteger(tipo) && await c.env.DB.prepare('SELECT 1 FROM tipos_pericia WHERE id = ?').bind(tipo).first();
    if (!existe) throw new Erro(400, 'O tipo de perícia escolhido não existe mais. Escolha outro.');
  }
  const data_nomeacao = dataISO(d.data_nomeacao, 'Data de nomeação');
  const data_aceitacao = dataISO(d.data_aceitacao, 'Data de aceitação');
  if (data_nomeacao && data_aceitacao && data_aceitacao < data_nomeacao) {
    throw new Erro(400, 'A data de aceitação não pode ser anterior à data de nomeação.');
  }
  const lista = (v: unknown, nome: string) => {
    if (v == null) return [];
    if (!Array.isArray(v)) throw new Erro(400, `${nome}: dados inválidos.`);
    if (v.length > LIMITE.linhas) throw new Erro(400, `${nome}: no máximo ${LIMITE.linhas}.`);
    return v;
  };
  const polo = (p: unknown, obrigatorio: boolean) => {
    if ((p == null || p === '') && !obrigatorio) return null;
    if (!NOME_POLO[String(p)]) throw new Erro(400, 'Escolha o polo (autor, réu ou outro).');
    return String(p);
  };
  const partes = lista(d.partes, 'Partes')
    .map((p: any) => ({ polo: polo(p?.polo, true), nome: texto(p?.nome, 'Nome da parte') }))
    .filter((p) => p.nome);
  const advogados = lista(d.advogados, 'Advogados')
    .map((a: any) => {
      const email = texto(a?.email, 'E-mail do advogado', LIMITE.curto);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Erro(400, `E-mail do advogado inválido: ${email}`);
      return {
        nome: texto(a?.nome, 'Nome do advogado'),
        oab: texto(a?.oab, 'OAB', 40),
        polo: polo(a?.polo, false),
        email,
        telefone: texto(a?.telefone, 'Telefone do advogado', 40),
      };
    })
    .filter((a) => a.nome || a.oab || a.email || a.telefone);
  if (advogados.some((a) => !a.nome)) throw new Erro(400, 'Informe o nome de cada advogado.');
  return {
    numero_cnj: cnj.digitos as string,
    uf,
    tribunal: texto(d.tribunal, 'Tribunal', 40),
    comarca: texto(d.comarca, 'Comarca', LIMITE.curto),
    vara: texto(d.vara, 'Vara', LIMITE.curto),
    tipo_pericia_id: tipo,
    juiz: texto(d.juiz, 'Juiz', LIMITE.curto),
    data_nomeacao,
    data_aceitacao,
    status,
    partes,
    advogados,
  };
}
type Proc = Awaited<ReturnType<typeof validarProcesso>>;

async function carregarProcesso(c: C, id: number) {
  const p = await c.env.DB.prepare(
    `SELECT p.*, t.nome AS tipo_pericia FROM processos p LEFT JOIN tipos_pericia t ON t.id = p.tipo_pericia_id WHERE p.id = ?`)
    .bind(id).first();
  if (!p) throw new Erro(404, 'Processo não encontrado.');
  const [partes, advogados] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT polo, nome FROM partes WHERE processo_id = ? ORDER BY ordem, id').bind(id),
    c.env.DB.prepare('SELECT nome, oab, polo, email, telefone FROM advogados WHERE processo_id = ? ORDER BY ordem, id').bind(id),
  ]);
  return { ...p, partes: partes.results, advogados: advogados.results };
}

// Descreve, campo a campo, o que mudou entre a versão guardada e a nova (para o histórico).
async function diferencas(c: C, antes: any, depois: Proc) {
  const nomeTipo = async (id: number | null) =>
    id ? ((await c.env.DB.prepare('SELECT nome FROM tipos_pericia WHERE id = ?').bind(id).first())?.nome ?? '—') : '—';
  const resumoPartes = (ps: any[]) => ps.map((p) => `${NOME_POLO[p.polo] ?? ''}: ${p.nome}`).join('; ') || '—';
  const resumoAdv = (as: any[]) => as.map((a) => [a.nome, a.oab && `OAB ${a.oab}`, a.polo && NOME_POLO[a.polo], a.email, a.telefone]
    .filter(Boolean).join(', ')).join('; ') || '—';
  const campos: [string, string, string][] = [
    ['Número', formatarCNJ(antes.numero_cnj), formatarCNJ(depois.numero_cnj)],
    ['Estado', antes.uf, depois.uf],
    ['Tribunal', antes.tribunal ?? '—', depois.tribunal ?? '—'],
    ['Comarca', antes.comarca ?? '—', depois.comarca ?? '—'],
    ['Vara', antes.vara ?? '—', depois.vara ?? '—'],
    ['Tipo de perícia', await nomeTipo(antes.tipo_pericia_id), await nomeTipo(depois.tipo_pericia_id)],
    ['Juiz', antes.juiz ?? '—', depois.juiz ?? '—'],
    ['Data de nomeação', dataBR(antes.data_nomeacao), dataBR(depois.data_nomeacao)],
    ['Data de aceitação', dataBR(antes.data_aceitacao), dataBR(depois.data_aceitacao)],
    ['Status', NOME_STATUS[antes.status], NOME_STATUS[depois.status]],
    ['Partes', resumoPartes(antes.partes), resumoPartes(depois.partes)],
    ['Advogados', resumoAdv(antes.advogados), resumoAdv(depois.advogados)],
  ];
  return campos.filter(([, a, b]) => a !== b).map(([campo, de, para]) => ({ campo, de, para }));
}

function gravarFilhos(c: C, idSql: string, idParam: unknown, p: Proc) {
  return [
    ...p.partes.map((x, i) => c.env.DB.prepare(`INSERT INTO partes (processo_id, polo, nome, ordem) VALUES (${idSql}, ?, ?, ?)`)
      .bind(idParam, x.polo, x.nome, i)),
    ...p.advogados.map((x, i) => c.env.DB.prepare(
      `INSERT INTO advogados (processo_id, nome, oab, polo, email, telefone, ordem) VALUES (${idSql}, ?, ?, ?, ?, ?, ?)`)
      .bind(idParam, x.nome, x.oab, x.polo, x.email, x.telefone, i)),
  ];
}

app.get('/api/processos', async (c) => {
  const [procs, partes] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT p.id, p.numero_cnj, p.uf, p.tribunal, p.comarca, p.vara, p.status, p.origem, p.conferido_em,
              p.data_nomeacao, p.atualizado_em, t.nome AS tipo_pericia
         FROM processos p LEFT JOIN tipos_pericia t ON t.id = p.tipo_pericia_id
        ORDER BY p.uf, p.atualizado_em DESC`),
    c.env.DB.prepare('SELECT processo_id, polo, nome FROM partes ORDER BY processo_id, ordem, id'),
  ]);
  const porProcesso = new Map<number, any[]>();
  for (const x of partes.results as any[]) {
    if (!porProcesso.has(x.processo_id)) porProcesso.set(x.processo_id, []);
    porProcesso.get(x.processo_id)!.push({ polo: x.polo, nome: x.nome });
  }
  return c.json({ processos: (procs.results as any[]).map((p) => ({ ...p, partes: porProcesso.get(p.id) ?? [] })) });
});

app.get('/api/processos/opcoes', async (c) => {
  // Valores já usados, para sugerir enquanto digita (comarca, vara, juiz).
  const [comarcas, varas, juizes] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT DISTINCT comarca AS v FROM processos WHERE comarca IS NOT NULL ORDER BY comarca'),
    c.env.DB.prepare('SELECT DISTINCT vara AS v FROM processos WHERE vara IS NOT NULL ORDER BY vara'),
    c.env.DB.prepare('SELECT DISTINCT juiz AS v FROM processos WHERE juiz IS NOT NULL ORDER BY juiz'),
  ]);
  const vals = (r: any) => (r.results as any[]).map((x) => x.v);
  return c.json({ comarcas: vals(comarcas), varas: vals(varas), juizes: vals(juizes) });
});

app.get('/api/processos/:id', async (c) => {
  const id = idNum(c.req.param('id'));
  const p = await carregarProcesso(c, id);
  const [anot, hist] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT id, texto, criado_em FROM anotacoes WHERE processo_id = ? ORDER BY criado_em DESC, id DESC').bind(id),
    c.env.DB.prepare('SELECT id, acao, detalhes, criado_em FROM processo_historico WHERE processo_id = ? ORDER BY criado_em DESC, id DESC').bind(id),
  ]);
  return c.json({
    processo: p,
    anotacoes: anot.results,
    historico: (hist.results as any[]).map((h) => ({ ...h, detalhes: h.detalhes ? JSON.parse(h.detalhes) : null })),
  });
});

async function cnjEmUso(c: C, digitos: string, excetoId = 0) {
  const r = await c.env.DB.prepare('SELECT id FROM processos WHERE numero_cnj = ? AND id <> ?').bind(digitos, excetoId).first();
  if (r) throw Object.assign(new Erro(409, `O processo ${formatarCNJ(digitos)} já está cadastrado.`), { existente: r.id });
}

// ---------- Etapa 3: prazos ----------

const rotuloPrazo = (p: { tipo: string; descricao?: string | null }) =>
  p.tipo === 'outro' ? (p.descricao || 'Outro prazo') : `${NOME_TIPO_PRAZO[p.tipo]}${p.descricao ? ` (${p.descricao})` : ''}`;

function validarPrazo(d: Record<string, any>) {
  const tipo = String(d.tipo ?? '');
  if (!NOME_TIPO_PRAZO[tipo]) throw new Erro(400, 'Escolha o tipo do prazo.');
  const descricao = texto(d.descricao, 'Descrição do prazo', LIMITE.medio, tipo === 'outro');
  const forma = String(d.forma ?? '');
  if (!NOME_FORMA[forma]) throw new Erro(400, 'Escolha como o prazo é contado.');
  const data_inicio = forma === 'data_certa' ? null : dataISO(d.data_inicio, 'Data da intimação');
  const dias = forma === 'data_certa' ? null : Number(d.dias);
  const calc = calcularVencimento({ forma, data_inicio, dias, data_certa: d.data_certa });
  if (calc.erro) throw new Erro(400, calc.erro);
  let vencimento = calc.vencimento as string;
  let ajuste_motivo: string | null = null;
  if (d.ajuste && d.ajuste.data) {
    const nova = dataISO(d.ajuste.data, 'Data ajustada à mão')!;
    ajuste_motivo = texto(d.ajuste.motivo, 'Motivo do ajuste (ex.: feriado local, recesso, portaria)', LIMITE.medio, true);
    if (data_inicio && nova <= data_inicio) throw new Erro(400, 'A data ajustada precisa ser depois da data da intimação.');
    if (nova !== vencimento) vencimento = nova; else ajuste_motivo = null;
  }
  return { tipo, descricao, forma, data_inicio, dias, vencimento_calculado: calc.vencimento as string, vencimento, ajuste_motivo };
}
type PrazoIn = ReturnType<typeof validarPrazo>;

async function carregarPrazo(c: C, id: number) {
  const p = await c.env.DB.prepare('SELECT * FROM prazos WHERE id = ?').bind(id).first();
  if (!p) throw new Erro(404, 'Prazo não encontrado.');
  return p;
}
// Cada mudança de prazo vai para o histórico do prazo e para o histórico do processo.
function eventoPrazo(c: C, prazoId: unknown, processoId: unknown, acao: string, textoHist: string,
  de: string | null = null, para: string | null = null, motivo: string | null = null, prazoIdSql = '?') {
  return [
    c.env.DB.prepare(`INSERT INTO prazo_eventos (prazo_id, acao, de, para, motivo) VALUES (${prazoIdSql}, ?, ?, ?, ?)`)
      .bind(prazoId, acao, de, para, motivo),
    c.env.DB.prepare(`INSERT INTO processo_historico (processo_id, acao, detalhes) VALUES (?, 'prazo', ?)`)
      .bind(processoId, JSON.stringify({ texto: textoHist })),
  ];
}

app.get('/api/prazos', async (c) => {
  const situacao = c.req.query('situacao') === 'concluidos' ? 'concluidos' : 'abertos';
  const r = await c.env.DB.prepare(
    `SELECT z.id, z.processo_id, z.tipo, z.descricao, z.forma, z.data_inicio, z.dias, z.vencimento, z.vencimento_calculado,
            z.concluido_em, p.numero_cnj, p.uf, p.tribunal, p.comarca, p.vara,
            (SELECT nome FROM partes WHERE processo_id = p.id AND polo = 'autor' ORDER BY ordem, id LIMIT 1) AS autor,
            (SELECT nome FROM partes WHERE processo_id = p.id AND polo = 'reu' ORDER BY ordem, id LIMIT 1) AS reu
       FROM prazos z JOIN processos p ON p.id = z.processo_id
      WHERE ${situacao === 'abertos' ? 'z.concluido_em IS NULL' : 'z.concluido_em IS NOT NULL'}
      ORDER BY ${situacao === 'abertos' ? 'z.vencimento, z.id' : 'z.concluido_em DESC'}
      LIMIT 500`).all();
  return c.json({ prazos: r.results });
});

app.get('/api/processos/:id/prazos', async (c) => {
  const id = idNum(c.req.param('id'));
  const proc = await c.env.DB.prepare('SELECT id, data_nomeacao FROM processos WHERE id = ?').bind(id).first();
  if (!proc) throw new Erro(404, 'Processo não encontrado.');
  const [prazos, eventos] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM prazos WHERE processo_id = ? ORDER BY concluido_em IS NOT NULL, vencimento, id').bind(id),
    c.env.DB.prepare(`SELECT e.* FROM prazo_eventos e JOIN prazos z ON z.id = e.prazo_id WHERE z.processo_id = ?
      ORDER BY e.criado_em DESC, e.id DESC`).bind(id),
  ]);
  return c.json({ data_nomeacao: proc.data_nomeacao, prazos: prazos.results, eventos: eventos.results });
});

app.post('/api/processos/:id/prazos', async (c) => {
  const id = idNum(c.req.param('id'));
  if (!await c.env.DB.prepare('SELECT 1 FROM processos WHERE id = ?').bind(id).first()) throw new Erro(404, 'Processo não encontrado.');
  const z = validarPrazo(await corpo(c));
  const novo = await c.env.DB.prepare(
    `INSERT INTO prazos (processo_id, tipo, descricao, forma, data_inicio, dias, vencimento_calculado, vencimento, ajuste_motivo)
     VALUES (?,?,?,?,?,?,?,?,?) RETURNING id`)
    .bind(id, z.tipo, z.descricao, z.forma, z.data_inicio, z.dias, z.vencimento_calculado, z.vencimento, z.ajuste_motivo).first();
  const extra = z.ajuste_motivo ? ` (contagem dava ${dataBRc(z.vencimento_calculado)}; ajustado à mão: ${z.ajuste_motivo})` : '';
  await c.env.DB.batch([
    ...eventoPrazo(c, novo.id, id, 'criado', `Prazo cadastrado: ${rotuloPrazo(z)}, vence em ${dataBRc(z.vencimento)}${extra}.`,
      null, z.vencimento, z.ajuste_motivo),
    c.env.DB.prepare('UPDATE processos SET atualizado_em = ? WHERE id = ?').bind(agora(), id),
  ]);
  return c.json({ id: novo.id, vencimento: z.vencimento }, 201);
});

app.put('/api/prazos/:id', async (c) => {
  const pid = idNum(c.req.param('id'));
  const antes = await carregarPrazo(c, pid);
  const z = validarPrazo(await corpo(c));
  const mudou = ['tipo', 'descricao', 'forma', 'data_inicio', 'dias', 'vencimento', 'ajuste_motivo']
    .some((k) => (antes as any)[k] !== (z as any)[k]);
  if (!mudou) return c.json({ id: pid, mudancas: 0 });
  const motivo = z.ajuste_motivo && z.ajuste_motivo !== antes.ajuste_motivo ? z.ajuste_motivo : null;
  const textoHist = antes.vencimento !== z.vencimento
    ? `Prazo alterado: ${rotuloPrazo(z)}, vencimento ${dataBRc(antes.vencimento)} → ${dataBRc(z.vencimento)}${motivo ? ` (${motivo})` : ''}.`
    : `Prazo alterado: ${rotuloPrazo(z)} (vencimento mantido em ${dataBRc(z.vencimento)}).`;
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE prazos SET tipo=?, descricao=?, forma=?, data_inicio=?, dias=?, vencimento_calculado=?, vencimento=?,
        ajuste_motivo=?, atualizado_em=? WHERE id=?`)
      .bind(z.tipo, z.descricao, z.forma, z.data_inicio, z.dias, z.vencimento_calculado, z.vencimento, z.ajuste_motivo, agora(), pid),
    ...eventoPrazo(c, pid, antes.processo_id, 'alterado', textoHist, antes.vencimento, z.vencimento, motivo),
  ]);
  return c.json({ id: pid, mudancas: 1 });
});

app.post('/api/prazos/:id/concluir', async (c) => {
  const pid = idNum(c.req.param('id'));
  const z = await carregarPrazo(c, pid);
  if (z.concluido_em) return c.json({ ok: true });
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE prazos SET concluido_em = ?, atualizado_em = ? WHERE id = ?').bind(agora(), agora(), pid),
    ...eventoPrazo(c, pid, z.processo_id, 'concluido', `Prazo concluído: ${rotuloPrazo(z as any)} (vencimento ${dataBRc(z.vencimento)}).`),
  ]);
  return c.json({ ok: true });
});

app.post('/api/prazos/:id/reabrir', async (c) => {
  const pid = idNum(c.req.param('id'));
  const z = await carregarPrazo(c, pid);
  if (!z.concluido_em) return c.json({ ok: true });
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE prazos SET concluido_em = NULL, atualizado_em = ? WHERE id = ?').bind(agora(), pid),
    ...eventoPrazo(c, pid, z.processo_id, 'reaberto', `Prazo reaberto: ${rotuloPrazo(z as any)} (vencimento ${dataBRc(z.vencimento)}).`),
  ]);
  return c.json({ ok: true });
});

app.post('/api/prazos/:id/prorrogar', async (c) => {
  const pid = idNum(c.req.param('id'));
  const z = await carregarPrazo(c, pid);
  const d = await corpo(c);
  const motivo = texto(d.motivo, 'Motivo da prorrogação', LIMITE.medio, true)!;
  let nova: string;
  if (d.modo === 'dias') {
    const n = Number(d.dias);
    if (!Number.isInteger(n) || n < 1 || n > 365) throw new Erro(400, 'Informe quantos dias úteis a mais (de 1 a 365).');
    nova = somarDiasUteis(z.vencimento, n).vencimento;
  } else {
    nova = dataISO(d.nova_data, 'Nova data')!;
    if (!dataValida(nova)) throw new Erro(400, 'Nova data inválida.');
  }
  if (nova <= z.vencimento) {
    throw new Erro(400, `A nova data precisa ser depois do vencimento atual (${dataBRc(z.vencimento)}). Para corrigir a data, use Editar.`);
  }
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE prazos SET vencimento = ?, atualizado_em = ? WHERE id = ?').bind(nova, agora(), pid),
    ...eventoPrazo(c, pid, z.processo_id, 'prorrogado',
      `Prazo prorrogado: ${rotuloPrazo(z as any)}, ${dataBRc(z.vencimento)} → ${dataBRc(nova)} (${motivo}).`, z.vencimento, nova, motivo),
  ]);
  return c.json({ ok: true, vencimento: nova });
});

app.delete('/api/prazos/:id', async (c) => {
  const pid = idNum(c.req.param('id'));
  const z = await carregarPrazo(c, pid);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM prazo_eventos WHERE prazo_id = ?').bind(pid),
    c.env.DB.prepare('DELETE FROM prazos WHERE id = ?').bind(pid),
    c.env.DB.prepare(`INSERT INTO processo_historico (processo_id, acao, detalhes) VALUES (?, 'prazo', ?)`)
      .bind(z.processo_id, JSON.stringify({ texto: `Prazo excluído: ${rotuloPrazo(z as any)}, que vencia em ${dataBRc(z.vencimento)}.` })),
  ]);
  return c.json({ ok: true });
});

app.post('/api/processos', async (c) => {
  const p = await validarProcesso(c, await corpo(c));
  await cnjEmUso(c, p.numero_cnj);
  const ID = '(SELECT id FROM processos WHERE numero_cnj = ?)';
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO processos (numero_cnj, uf, tribunal, comarca, vara, tipo_pericia_id, juiz, data_nomeacao, data_aceitacao, status)
       VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .bind(p.numero_cnj, p.uf, p.tribunal, p.comarca, p.vara, p.tipo_pericia_id, p.juiz, p.data_nomeacao, p.data_aceitacao, p.status),
    ...gravarFilhos(c, ID, p.numero_cnj, p),
    c.env.DB.prepare(`INSERT INTO processo_historico (processo_id, acao) VALUES (${ID}, 'criado')`).bind(p.numero_cnj),
  ]);
  const novo = await c.env.DB.prepare('SELECT id FROM processos WHERE numero_cnj = ?').bind(p.numero_cnj).first();
  return c.json({ id: novo.id }, 201);
});

app.put('/api/processos/:id', async (c) => {
  const id = idNum(c.req.param('id'));
  const antes = await carregarProcesso(c, id);
  const p = await validarProcesso(c, await corpo(c));
  await cnjEmUso(c, p.numero_cnj, id);
  const mudancas = await diferencas(c, antes, p);
  if (!mudancas.length) return c.json({ id, mudancas: 0 });
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE processos SET numero_cnj=?, uf=?, tribunal=?, comarca=?, vara=?, tipo_pericia_id=?, juiz=?,
              data_nomeacao=?, data_aceitacao=?, status=?, atualizado_em=? WHERE id=?`)
      .bind(p.numero_cnj, p.uf, p.tribunal, p.comarca, p.vara, p.tipo_pericia_id, p.juiz,
        p.data_nomeacao, p.data_aceitacao, p.status, agora(), id),
    c.env.DB.prepare('DELETE FROM partes WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM advogados WHERE processo_id = ?').bind(id),
    ...gravarFilhos(c, '?', id, p),
    c.env.DB.prepare(`INSERT INTO processo_historico (processo_id, acao, detalhes) VALUES (?, 'alterado', ?)`)
      .bind(id, JSON.stringify(mudancas)),
  ]);
  return c.json({ id, mudancas: mudancas.length });
});

// Troca rápida de status, direto na página do processo.
app.post('/api/processos/:id/status', async (c) => {
  const id = idNum(c.req.param('id'));
  const status = String((await corpo(c)).status ?? '');
  if (!NOME_STATUS[status]) throw new Erro(400, 'Status inválido.');
  const atual = await c.env.DB.prepare('SELECT status FROM processos WHERE id = ?').bind(id).first();
  if (!atual) throw new Erro(404, 'Processo não encontrado.');
  if (atual.status === status) return c.json({ ok: true });
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE processos SET status = ?, atualizado_em = ? WHERE id = ?').bind(status, agora(), id),
    c.env.DB.prepare(`INSERT INTO processo_historico (processo_id, acao, detalhes) VALUES (?, 'alterado', ?)`)
      .bind(id, JSON.stringify([{ campo: 'Status', de: NOME_STATUS[atual.status], para: NOME_STATUS[status] }])),
  ]);
  return c.json({ ok: true });
});

app.post('/api/processos/:id/conferido', async (c) => {
  const id = idNum(c.req.param('id'));
  const r = await c.env.DB.prepare('UPDATE processos SET conferido_em = ? WHERE id = ? AND conferido_em IS NULL').bind(agora(), id).run();
  if (r.meta.changes) {
    await c.env.DB.prepare(`INSERT INTO processo_historico (processo_id, acao) VALUES (?, 'conferido')`).bind(id).run();
  }
  return c.json({ ok: true });
});

app.delete('/api/processos/:id', async (c) => {
  const id = idNum(c.req.param('id'));
  const p = await c.env.DB.prepare('SELECT numero_cnj FROM processos WHERE id = ?').bind(id).first();
  if (!p) throw new Erro(404, 'Processo não encontrado.');
  // Exige o número digitado de novo, para não apagar por um toque acidental.
  if (soDigitos((await corpo(c)).confirmacao) !== p.numero_cnj) {
    throw new Erro(400, 'O número digitado não confere com o deste processo. Nada foi apagado.');
  }
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM prazo_eventos WHERE prazo_id IN (SELECT id FROM prazos WHERE processo_id = ?)').bind(id),
    c.env.DB.prepare('DELETE FROM prazos WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM partes WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM advogados WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM anotacoes WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM processo_historico WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM processos WHERE id = ?').bind(id),
  ]);
  await auditar(c, 'processo_excluido', c.get('u').id, { processo_id: id, numero: formatarCNJ(p.numero_cnj) });
  return c.json({ ok: true });
});

app.post('/api/processos/:id/anotacoes', async (c) => {
  const id = idNum(c.req.param('id'));
  const t = texto((await corpo(c)).texto, 'Anotação', LIMITE.longo, true);
  if (!await c.env.DB.prepare('SELECT 1 FROM processos WHERE id = ?').bind(id).first()) throw new Erro(404, 'Processo não encontrado.');
  await c.env.DB.prepare('INSERT INTO anotacoes (processo_id, texto) VALUES (?, ?)').bind(id, t).run();
  return c.json({ ok: true }, 201);
});

app.delete('/api/processos/:id/anotacoes/:aid', async (c) => {
  const id = idNum(c.req.param('id'));
  const aid = idNum(c.req.param('aid'));
  const a = await c.env.DB.prepare('SELECT texto FROM anotacoes WHERE id = ? AND processo_id = ?').bind(aid, id).first();
  if (!a) throw new Erro(404, 'Anotação não encontrada.');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM anotacoes WHERE id = ?').bind(aid),
    c.env.DB.prepare(`INSERT INTO processo_historico (processo_id, acao, detalhes) VALUES (?, 'anotacao_excluida', ?)`)
      .bind(id, JSON.stringify({ texto: String(a.texto).slice(0, 300) })),
  ]);
  return c.json({ ok: true });
});

// ---------- tipos de perícia ----------

app.get('/api/tipos-pericia', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT t.id, t.nome, (SELECT COUNT(*) FROM processos p WHERE p.tipo_pericia_id = t.id) AS em_uso
       FROM tipos_pericia t ORDER BY t.nome COLLATE NOCASE`).all();
  return c.json({ tipos: r.results });
});
async function nomeTipoLivre(c: C, nome: string, excetoId = 0) {
  if (await c.env.DB.prepare('SELECT 1 FROM tipos_pericia WHERE nome = ? AND id <> ?').bind(nome, excetoId).first()) {
    throw new Erro(409, `Já existe o tipo "${nome}".`);
  }
}
app.post('/api/tipos-pericia', async (c) => {
  const nome = texto((await corpo(c)).nome, 'Nome do tipo', LIMITE.curto, true)!;
  await nomeTipoLivre(c, nome);
  const r = await c.env.DB.prepare('INSERT INTO tipos_pericia (nome) VALUES (?) RETURNING id').bind(nome).first();
  return c.json({ id: r.id, nome }, 201);
});
app.put('/api/tipos-pericia/:id', async (c) => {
  const id = idNum(c.req.param('id'));
  const nome = texto((await corpo(c)).nome, 'Nome do tipo', LIMITE.curto, true)!;
  await nomeTipoLivre(c, nome, id);
  const r = await c.env.DB.prepare('UPDATE tipos_pericia SET nome = ? WHERE id = ?').bind(nome, id).run();
  if (!r.meta.changes) throw new Erro(404, 'Tipo não encontrado.');
  return c.json({ ok: true });
});
app.delete('/api/tipos-pericia/:id', async (c) => {
  const id = idNum(c.req.param('id'));
  const uso = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM processos WHERE tipo_pericia_id = ?').bind(id).first();
  if (uso.n > 0) throw new Erro(409, `Este tipo está em ${uso.n} processo(s). Troque o tipo nesses processos ou renomeie, em vez de apagar.`);
  await c.env.DB.prepare('DELETE FROM tipos_pericia WHERE id = ?').bind(id).run();
  return c.json({ ok: true });
});

app.all('/api/*', (c) => c.json({ erro: 'Endereço não encontrado.' }, 404));

export default { fetch: app.fetch };
