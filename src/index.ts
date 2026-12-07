// Perícias — servidor do aplicativo
// Etapa 1: entrar, sair, link de primeiro acesso e trava de login em todo o resto de /api.
import { Hono } from 'hono';
import type { Context, Next } from 'hono';
// @ts-ignore: arquivo JavaScript compartilhado com as telas
import { analisarCNJ, NOME_UF, NOME_STATUS, NOME_POLO, soDigitos, formatarCNJ, NOME_TIPO_PRAZO, NOME_FORMA,
  calcularVencimento, somarDiasUteis, dataValida, dataBR as dataBRc, hojeBR as hojeBRc, FASES, FASE_POR_ID, FASES_DO_CADASTRO,
  progressoFases, NOME_TIPO_HONORARIO, NOME_ORIGEM, reais, dividirParcelas, somarMeses, LIMITE_CENTAVOS } from '../public/comum.js';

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
  // Renovação automática (decidida pela Larissa em 29/11/2026): enquanto o app é usado, o login vale mais 30 dias
  // a partir do último uso. A consulta que o celular faz ao receber um aviso NÃO conta como uso.
  // Confere no máximo uma vez por hora.
  if (!r.ultimo_uso_em || Date.now() - Date.parse(r.ultimo_uso_em) > 36e5) {
    if (c.req.path === '/api/avisos/agora') {
      await c.env.DB.prepare('UPDATE sessoes SET ultimo_uso_em = ? WHERE id = ?').bind(agora(), id).run();
    } else {
      await c.env.DB.prepare('UPDATE sessoes SET ultimo_uso_em = ?, expira_em = ? WHERE id = ?')
        .bind(agora(), daqui(DIAS_SESSAO * DIA), id).run();
      c.header('Set-Cookie', cookieSessao(token, DIAS_SESSAO * 86400));
    }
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
  await processarImportacoes(c.env);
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
    fases: progressoFases(await lerFases(c, id)),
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
    c.env.DB.prepare('DELETE FROM avisos_enviados WHERE prazo_id = ?').bind(pid),
    c.env.DB.prepare('DELETE FROM prazos WHERE id = ?').bind(pid),
    c.env.DB.prepare(`INSERT INTO processo_historico (processo_id, acao, detalhes) VALUES (?, 'prazo', ?)`)
      .bind(z.processo_id, JSON.stringify({ texto: `Prazo excluído: ${rotuloPrazo(z as any)}, que vencia em ${dataBRc(z.vencimento)}.` })),
  ]);
  return c.json({ ok: true });
});

// Cadastrar o processo já é aceitar a nomeação (decisão da Larissa, 07/12/2026): Nomeação e Aceitação/Honorários
// entram feitas, com as datas que ela informou no cadastro (podem ficar sem data e ser preenchidas depois).
function fasesDoCadastro(c: C, idSql: string, idBind: unknown, p: any) {
  return FASES_DO_CADASTRO.map(([fase, campo]: [string, string]) => c.env.DB.prepare(
    `INSERT INTO fases (processo_id, fase, situacao, data) VALUES (${idSql}, ?, 'feita', ?)`).bind(idBind, fase, p[campo] || null));
}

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
    ...fasesDoCadastro(c, ID, p.numero_cnj, p),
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
    // data de nomeação/aceitação mudou no cadastro: acompanha na fase, se a fase ainda estiver com a data antiga (ou sem data)
    ...FASES_DO_CADASTRO.filter(([, campo]: [string, string]) => ((antes as any)[campo] ?? null) !== (p[campo] ?? null))
      .map(([fase, campo]: [string, string]) => c.env.DB.prepare(
        `UPDATE fases SET data = ?, atualizado_em = ? WHERE processo_id = ? AND fase = ? AND situacao = 'feita' AND (data IS NULL OR data = ?)`)
        .bind(p[campo] || null, agora(), id, fase, (antes as any)[campo] ?? null)),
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
    c.env.DB.prepare('DELETE FROM avisos_enviados WHERE prazo_id IN (SELECT id FROM prazos WHERE processo_id = ?)').bind(id),
    c.env.DB.prepare('DELETE FROM prazos WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM fases WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM recebimentos WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM parcelas WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM honorarios_valores WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM baixas WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM partes WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM advogados WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM anotacoes WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM processo_historico WHERE processo_id = ?').bind(id),
    c.env.DB.prepare('UPDATE importacoes SET processo_id = NULL WHERE processo_id = ?').bind(id),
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


// ---------- Etapa 5: fases ----------

async function lerFases(c: C, id: number) {
  const { results } = await c.env.DB.prepare('SELECT fase, situacao, data, observacao, atualizado_em FROM fases WHERE processo_id = ?').bind(id).all();
  const por = Object.fromEntries((results as any[]).map((f) => [f.fase, f]));
  return FASES.map((f: any) => ({ fase: f.id, situacao: 'pendente', data: null, observacao: null, ...(por[f.id] || {}) }));
}

app.get('/api/processos/:id/fases', async (c) => {
  const id = idNum(c.req.param('id'));
  if (!await c.env.DB.prepare('SELECT 1 FROM processos WHERE id = ?').bind(id).first()) throw new Erro(404, 'Processo não encontrado.');
  const fases = await lerFases(c, id);
  // prazos em aberto, para a pergunta "concluir também o prazo?"
  const { results: prazos } = await c.env.DB.prepare(
    'SELECT id, tipo, descricao, vencimento FROM prazos WHERE processo_id = ? AND concluido_em IS NULL ORDER BY vencimento').bind(id).all();
  return c.json({ fases, progresso: progressoFases(fases), prazos_abertos: prazos });
});

app.put('/api/processos/:id/fases/:fase', async (c) => {
  const id = idNum(c.req.param('id'));
  const fase = FASE_POR_ID[c.req.param('fase')];
  if (!fase) throw new Erro(404, 'Fase não encontrada.');
  if (!await c.env.DB.prepare('SELECT 1 FROM processos WHERE id = ?').bind(id).first()) throw new Erro(404, 'Processo não encontrado.');
  const d = await corpo(c);
  const situacao = String(d.situacao ?? '');
  if (!['pendente', 'feita', 'nao_se_aplica'].includes(situacao)) throw new Erro(400, 'Situação da fase inválida.');
  let data: string | null = null;
  if (situacao === 'feita') {
    data = dataISO(d.data || hojeBRc(), 'Data da fase')!;
    if (data > hojeBRc()) throw new Erro(400, 'A data em que a fase foi feita não pode ser depois de hoje.');
  }
  const observacao = texto(d.observacao, 'Observação da fase', 500);
  const antes = (await lerFases(c, id)).find((f) => f.fase === fase.id)!;
  if (antes.situacao === situacao && (antes.data ?? null) === data && (antes.observacao ?? null) === observacao) {
    return c.json({ ok: true, mudou: false });
  }
  const partes: string[] = [];
  if (antes.situacao !== situacao || (situacao === 'feita' && antes.data !== data)) {
    partes.push(situacao === 'feita' ? `marcada como feita em ${dataBRc(data)}`
      : situacao === 'nao_se_aplica' ? 'marcada como "não se aplica"' : 'voltou para pendente');
  }
  if ((antes.observacao ?? null) !== observacao) partes.push(observacao ? `observação: "${observacao}"` : 'observação apagada');
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO fases (processo_id, fase, situacao, data, observacao, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)
                      ON CONFLICT (processo_id, fase) DO UPDATE SET situacao = excluded.situacao, data = excluded.data,
                        observacao = excluded.observacao, atualizado_em = excluded.atualizado_em`)
      .bind(id, fase.id, situacao, data, observacao, agora()),
    c.env.DB.prepare(`INSERT INTO processo_historico (processo_id, acao, detalhes) VALUES (?, 'fase', ?)`)
      .bind(id, JSON.stringify({ texto: `Fase ${fase.nome}: ${partes.join('; ')}.` })),
    c.env.DB.prepare('UPDATE processos SET atualizado_em = ? WHERE id = ?').bind(agora(), id),
  ]);
  return c.json({ ok: true, mudou: true });
});


// ---------- Etapa 6: financeiro ----------
// Valores em centavos. Pendente = (arbitrado vigente + contratado vigente) − recebido bruto − baixas.
// Sem despesas e reembolsos, por decisão da Larissa.

function centavos(v: unknown, campo: string, obrigatorio = true): number {
  if ((v == null || v === '') && !obrigatorio) return 0;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0 || n > LIMITE_CENTAVOS) throw new Erro(400, `${campo}: valor inválido.`);
  if (obrigatorio && n === 0) throw new Erro(400, `${campo}: informe um valor maior que zero.`);
  return n;
}
async function exigirProcesso(c: C, id: number) {
  const p = await c.env.DB.prepare('SELECT id, status FROM processos WHERE id = ?').bind(id).first();
  if (!p) throw new Erro(404, 'Processo não encontrado.');
  return p;
}
function histFin(c: C, id: number, textoHist: string) {
  return [
    c.env.DB.prepare(`INSERT INTO processo_historico (processo_id, acao, detalhes) VALUES (?, 'financeiro', ?)`)
      .bind(id, JSON.stringify({ texto: textoHist })),
    c.env.DB.prepare('UPDATE processos SET atualizado_em = ? WHERE id = ?').bind(agora(), id),
  ];
}
async function financeiroDoProcesso(c: C, id: number) {
  const db = c.env.DB;
  const [v, pa, rc, bx] = await db.batch([
    db.prepare('SELECT * FROM honorarios_valores WHERE processo_id = ? ORDER BY data DESC, id DESC').bind(id),
    db.prepare(`SELECT p.*, (SELECT r.data FROM recebimentos r WHERE r.parcela_id = p.id ORDER BY r.data LIMIT 1) AS paga_em
                  FROM parcelas p WHERE p.processo_id = ? ORDER BY p.numero, p.id`).bind(id),
    db.prepare('SELECT * FROM recebimentos WHERE processo_id = ? ORDER BY data DESC, id DESC').bind(id),
    db.prepare('SELECT * FROM baixas WHERE processo_id = ? ORDER BY data DESC, id DESC').bind(id),
  ]);
  const valores = v.results as any[], recebimentos = rc.results as any[], baixas = bx.results as any[];
  const vigente = (t: string) => valores.find((x) => x.tipo === t) ?? null;
  const proposto = vigente('proposto'), arbitrado = vigente('arbitrado'), contratado = vigente('contratado');
  const base = (arbitrado?.valor_centavos ?? 0) + (contratado?.valor_centavos ?? 0);
  const soma = (l: any[], f: (x: any) => number) => l.reduce((a, x) => a + f(x), 0);
  const bruto = soma(recebimentos, (r) => r.bruto_centavos);
  const retencoes = soma(recebimentos, (r) => r.ir_centavos + r.inss_centavos + r.iss_centavos + r.outras_centavos);
  const baixado = soma(baixas, (b) => b.valor_centavos);
  return {
    valores, parcelas: pa.results, recebimentos, baixas,
    resumo: {
      proposto: proposto?.valor_centavos ?? null, arbitrado: arbitrado?.valor_centavos ?? null, contratado: contratado?.valor_centavos ?? null,
      base, recebido_bruto: bruto, retencoes, recebido_liquido: bruto - retencoes,
      adiantado: soma(recebimentos.filter((r) => r.adiantamento), (r) => r.bruto_centavos),
      baixado, pendente: base ? Math.max(base - bruto - baixado, 0) : null, excedente: base ? Math.max(bruto + baixado - base, 0) : 0,
    },
  };
}

app.get('/api/processos/:id/financeiro', async (c) => {
  const id = idNum(c.req.param('id'));
  await exigirProcesso(c, id);
  return c.json(await financeiroDoProcesso(c, id));
});

app.post('/api/processos/:id/honorarios', async (c) => {
  const id = idNum(c.req.param('id'));
  await exigirProcesso(c, id);
  const d = await corpo(c);
  const tipo = String(d.tipo ?? '');
  if (!NOME_TIPO_HONORARIO[tipo]) throw new Erro(400, 'Escolha se o valor é proposto, arbitrado ou contratado.');
  const data = dataISO(d.data, 'Data')!;
  if (!data) throw new Erro(400, 'Informe a data.');
  let horas: number | null = null;
  if (d.horas != null && d.horas !== '') {
    horas = Number(d.horas);
    if (!Number.isFinite(horas) || horas <= 0 || horas > 10000) throw new Erro(400, 'Horas: valor inválido.');
  }
  const valorHora = d.valor_hora_centavos ? centavos(d.valor_hora_centavos, 'Valor da hora') : null;
  const valor = centavos(d.valor_centavos, 'Valor total');
  const observacao = texto(d.observacao, 'Observação', LIMITE.medio);
  const nome = NOME_TIPO_HONORARIO[tipo].toLowerCase();
  const detalhe = horas && valorHora ? ` (${String(horas).replace('.', ',')} h × ${reais(valorHora)})` : '';
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO honorarios_valores (processo_id, tipo, data, horas, valor_hora_centavos, valor_centavos, observacao)
                      VALUES (?,?,?,?,?,?,?)`).bind(id, tipo, data, horas, valorHora, valor, observacao),
    ...histFin(c, id, `Honorário ${nome} registrado: ${reais(valor)}${detalhe}, em ${dataBRc(data)}${observacao ? ` — ${observacao}` : ''}.`),
  ]);
  return c.json({ ok: true }, 201);
});
app.delete('/api/honorarios/:hid', async (c) => {
  const hid = idNum(c.req.param('hid'));
  const h = await c.env.DB.prepare('SELECT * FROM honorarios_valores WHERE id = ?').bind(hid).first();
  if (!h) throw new Erro(404, 'Valor não encontrado.');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM honorarios_valores WHERE id = ?').bind(hid),
    ...histFin(c, h.processo_id, `Honorário ${NOME_TIPO_HONORARIO[h.tipo].toLowerCase()} apagado: ${reais(h.valor_centavos)} de ${dataBRc(h.data)}.`),
  ]);
  return c.json({ ok: true });
});

app.post('/api/processos/:id/parcelas', async (c) => {
  const id = idNum(c.req.param('id'));
  await exigirProcesso(c, id);
  const d = await corpo(c);
  const n = Number(d.quantidade);
  if (!Number.isInteger(n) || n < 1 || n > 60) throw new Erro(400, 'Quantidade de parcelas: de 1 a 60.');
  const primeiro = dataISO(d.primeiro_vencimento, 'Primeiro vencimento');
  if (!primeiro) throw new Erro(400, 'Informe o primeiro vencimento.');
  const total = centavos(d.valor_total_centavos, 'Valor total');
  if (total < n) throw new Erro(400, 'Valor total pequeno demais para essa quantidade de parcelas.');
  const ultimo = (await c.env.DB.prepare('SELECT COALESCE(MAX(numero), 0) AS n FROM parcelas WHERE processo_id = ?').bind(id).first()).n;
  const valores = dividirParcelas(total, n);
  await c.env.DB.batch([
    ...valores.map((v, i) => c.env.DB.prepare('INSERT INTO parcelas (processo_id, numero, vencimento, valor_centavos) VALUES (?,?,?,?)')
      .bind(id, ultimo + i + 1, somarMeses(primeiro, i), v)),
    ...histFin(c, id, `${n} parcela(s) prevista(s), total de ${reais(total)}, a partir de ${dataBRc(primeiro)}.`),
  ]);
  return c.json({ ok: true }, 201);
});
app.delete('/api/parcelas/:pid', async (c) => {
  const pid = idNum(c.req.param('pid'));
  const p = await c.env.DB.prepare('SELECT * FROM parcelas WHERE id = ?').bind(pid).first();
  if (!p) throw new Erro(404, 'Parcela não encontrada.');
  if (await c.env.DB.prepare('SELECT 1 FROM recebimentos WHERE parcela_id = ?').bind(pid).first()) {
    throw new Erro(409, 'Esta parcela já tem recebimento lançado. Apague o recebimento antes.');
  }
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM parcelas WHERE id = ?').bind(pid),
    ...histFin(c, p.processo_id, `Parcela ${p.numero} apagada (${reais(p.valor_centavos)}, vencimento ${dataBRc(p.vencimento)}).`),
  ]);
  return c.json({ ok: true });
});

app.post('/api/processos/:id/recebimentos', async (c) => {
  const id = idNum(c.req.param('id'));
  await exigirProcesso(c, id);
  const d = await corpo(c);
  const data = dataISO(d.data, 'Data do recebimento');
  if (!data) throw new Erro(400, 'Informe a data do recebimento.');
  if (data > hojeBRc()) throw new Erro(400, 'A data do recebimento não pode ser depois de hoje.');
  const bruto = centavos(d.bruto_centavos, 'Valor bruto');
  const ir = centavos(d.ir_centavos, 'IR retido', false), inss = centavos(d.inss_centavos, 'INSS retido', false);
  const iss = centavos(d.iss_centavos, 'ISS retido', false), outras = centavos(d.outras_centavos, 'Outras retenções', false);
  if (ir + inss + iss + outras > bruto) throw new Erro(400, 'As retenções somam mais que o valor bruto.');
  const origem = String(d.origem ?? '');
  if (!NOME_ORIGEM[origem]) throw new Erro(400, 'Escolha a origem do pagamento.');
  const adiantamento = d.adiantamento ? 1 : 0;
  let parcela: any = null;
  if (d.parcela_id) {
    parcela = await c.env.DB.prepare('SELECT * FROM parcelas WHERE id = ? AND processo_id = ?').bind(Number(d.parcela_id), id).first();
    if (!parcela) throw new Erro(400, 'Parcela não encontrada neste processo.');
    if (await c.env.DB.prepare('SELECT 1 FROM recebimentos WHERE parcela_id = ?').bind(parcela.id).first()) {
      throw new Erro(409, `A parcela ${parcela.numero} já está paga.`);
    }
  }
  const observacao = texto(d.observacao, 'Observação', LIMITE.medio);
  const ret = ir + inss + iss + outras;
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO recebimentos (processo_id, data, bruto_centavos, ir_centavos, inss_centavos, iss_centavos, outras_centavos,
                        origem, adiantamento, parcela_id, observacao) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(id, data, bruto, ir, inss, iss, outras, origem, adiantamento, parcela?.id ?? null, observacao),
    ...histFin(c, id, `Recebimento de ${reais(bruto)} em ${dataBRc(data)} (${NOME_ORIGEM[origem]})` +
      `${ret ? `, retenções de ${reais(ret)}, líquido ${reais(bruto - ret)}` : ''}${adiantamento ? ', adiantamento' : ''}` +
      `${parcela ? `, parcela ${parcela.numero}` : ''}.`),
  ]);
  return c.json({ ok: true }, 201);
});
app.delete('/api/recebimentos/:rid', async (c) => {
  const rid = idNum(c.req.param('rid'));
  const r = await c.env.DB.prepare('SELECT * FROM recebimentos WHERE id = ?').bind(rid).first();
  if (!r) throw new Erro(404, 'Recebimento não encontrado.');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM recebimentos WHERE id = ?').bind(rid),
    ...histFin(c, r.processo_id, `Recebimento apagado: ${reais(r.bruto_centavos)} de ${dataBRc(r.data)}.`),
  ]);
  return c.json({ ok: true });
});

app.post('/api/processos/:id/baixas', async (c) => {
  const id = idNum(c.req.param('id'));
  await exigirProcesso(c, id);
  const d = await corpo(c);
  const motivo = texto(d.motivo, 'Motivo da baixa', LIMITE.medio, true)!;
  const data = dataISO(d.data || hojeBRc(), 'Data da baixa')!;
  const { resumo } = await financeiroDoProcesso(c, id);
  if (!resumo.pendente) throw new Erro(409, 'Não há saldo pendente para dar baixa.');
  const valor = d.valor_centavos ? centavos(d.valor_centavos, 'Valor da baixa') : resumo.pendente;
  if (valor > resumo.pendente) throw new Erro(400, `A baixa não pode passar do saldo pendente (${reais(resumo.pendente)}).`);
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO baixas (processo_id, data, valor_centavos, motivo) VALUES (?,?,?,?)').bind(id, data, valor, motivo),
    ...histFin(c, id, `Baixa no saldo de ${reais(valor)} em ${dataBRc(data)}: ${motivo}.`),
  ]);
  return c.json({ ok: true }, 201);
});
app.delete('/api/baixas/:bid', async (c) => {
  const bid = idNum(c.req.param('bid'));
  const b = await c.env.DB.prepare('SELECT * FROM baixas WHERE id = ?').bind(bid).first();
  if (!b) throw new Erro(404, 'Baixa não encontrada.');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM baixas WHERE id = ?').bind(bid),
    ...histFin(c, b.processo_id, `Baixa desfeita: ${reais(b.valor_centavos)} (${b.motivo}). O valor voltou para o pendente.`),
  ]);
  return c.json({ ok: true });
});

// Pendentes de cada processo (a mesma conta da aba Financeiro), usados na página Financeiro e no Painel.
async function pendentesPorProcesso(db: any) {
  const [procs, vals, recs, bxs, parcs] = await db.batch([
    db.prepare(`SELECT p.id, p.numero_cnj, p.uf, p.tribunal, p.comarca, p.status,
                  (SELECT nome FROM partes WHERE processo_id = p.id AND polo = 'autor' ORDER BY ordem, id LIMIT 1) AS autor,
                  (SELECT nome FROM partes WHERE processo_id = p.id AND polo = 'reu' ORDER BY ordem, id LIMIT 1) AS reu
                  FROM processos p`),
    db.prepare(`SELECT processo_id, tipo, valor_centavos FROM honorarios_valores ORDER BY data DESC, id DESC`),
    db.prepare(`SELECT processo_id, SUM(bruto_centavos) AS bruto FROM recebimentos GROUP BY processo_id`),
    db.prepare(`SELECT processo_id, SUM(valor_centavos) AS v FROM baixas GROUP BY processo_id`),
    db.prepare(`SELECT p.processo_id, p.numero, p.vencimento, p.valor_centavos FROM parcelas p
                 WHERE NOT EXISTS (SELECT 1 FROM recebimentos r WHERE r.parcela_id = p.id) ORDER BY p.vencimento`),
  ]);
  // vigente de cada tipo por processo = o primeiro na ordem (mais recente)
  const vig = new Map<string, number>();
  for (const v of vals.results as any[]) { const k = `${v.processo_id}|${v.tipo}`; if (!vig.has(k)) vig.set(k, v.valor_centavos); }
  const rec = new Map((recs.results as any[]).map((r) => [r.processo_id, r.bruto]));
  const bx = new Map((bxs.results as any[]).map((b) => [b.processo_id, b.v]));
  const proxParcela = new Map<number, any>();
  for (const p of parcs.results as any[]) if (!proxParcela.has(p.processo_id)) proxParcela.set(p.processo_id, p);
  return (procs.results as any[]).map((p) => {
    const base = (vig.get(`${p.id}|arbitrado`) ?? 0) + (vig.get(`${p.id}|contratado`) ?? 0);
    const pendente = base ? Math.max(base - (rec.get(p.id) ?? 0) - (bx.get(p.id) ?? 0), 0) : 0;
    return { ...p, base, recebido: rec.get(p.id) ?? 0, pendente, proxima_parcela: proxParcela.get(p.id) ?? null };
  }).filter((p) => p.pendente > 0).sort((a, b) => b.pendente - a.pendente);
}

// Visão geral: receita pelo regime de caixa (data do recebimento), por mês, estado e tribunal; pendentes por processo.
app.get('/api/financeiro', async (c) => {
  const db = c.env.DB;
  const hoje = hojeBRc();
  const ano = /^\d{4}$/.test(c.req.query('ano') ?? '') ? c.req.query('ano')! : hoje.slice(0, 4);
  const RET = 'r.ir_centavos + r.inss_centavos + r.iss_centavos + r.outras_centavos';
  const [meses, ufs, tribs, anos] = await db.batch([
    db.prepare(`SELECT substr(r.data, 6, 2) AS mes, SUM(r.bruto_centavos) AS bruto, SUM(${RET}) AS retencoes, COUNT(*) AS qtd
                  FROM recebimentos r WHERE substr(r.data, 1, 4) = ? GROUP BY mes ORDER BY mes`).bind(ano),
    db.prepare(`SELECT p.uf AS chave, SUM(r.bruto_centavos) AS bruto, SUM(${RET}) AS retencoes FROM recebimentos r
                  JOIN processos p ON p.id = r.processo_id WHERE substr(r.data, 1, 4) = ? GROUP BY p.uf ORDER BY bruto DESC`).bind(ano),
    db.prepare(`SELECT COALESCE(p.tribunal, 'Não informado') AS chave, SUM(r.bruto_centavos) AS bruto, SUM(${RET}) AS retencoes
                  FROM recebimentos r JOIN processos p ON p.id = r.processo_id WHERE substr(r.data, 1, 4) = ?
                 GROUP BY chave ORDER BY bruto DESC`).bind(ano),
    db.prepare(`SELECT DISTINCT substr(data, 1, 4) AS ano FROM recebimentos ORDER BY ano DESC`),
  ]);
  const pendentes = await pendentesPorProcesso(db);
  const m = meses.results as any[];
  const total = m.reduce((a, x) => ({ bruto: a.bruto + x.bruto, retencoes: a.retencoes + x.retencoes }), { bruto: 0, retencoes: 0 });
  const listaAnos = [...new Set([hoje.slice(0, 4), ano, ...(anos.results as any[]).map((a) => a.ano)])].sort().reverse();
  return c.json({
    ano, anos: listaAnos, meses: m, por_uf: ufs.results, por_tribunal: tribs.results,
    total: { ...total, liquido: total.bruto - total.retencoes },
    mes_atual: m.find((x) => `${ano}-${x.mes}` === hoje.slice(0, 7)) ?? null,
    pendentes, total_pendente: pendentes.reduce((a, p) => a + p.pendente, 0),
  });
});

// ---------- Etapa 7: painel ----------

app.get('/api/painel', async (c) => {
  const db = c.env.DB;
  await processarImportacoes(c.env);
  const hoje = hojeBRc();
  const ENC = "('concluido','encerrado_sem_laudo')";
  const [porStatus, porUf, prazos, contagem, mes, andamento, conferir, importErros] = await db.batch([
    db.prepare('SELECT status, COUNT(*) AS n FROM processos GROUP BY status'),
    db.prepare(`SELECT uf, COUNT(*) AS n FROM processos WHERE status NOT IN ${ENC} GROUP BY uf ORDER BY n DESC`),
    db.prepare(`SELECT z.id, z.processo_id, z.tipo, z.descricao, z.vencimento, z.concluido_em, p.numero_cnj, p.comarca, p.tribunal,
                  (SELECT nome FROM partes WHERE processo_id = p.id AND polo = 'autor' ORDER BY ordem, id LIMIT 1) AS autor,
                  (SELECT nome FROM partes WHERE processo_id = p.id AND polo = 'reu' ORDER BY ordem, id LIMIT 1) AS reu
                  FROM prazos z JOIN processos p ON p.id = z.processo_id
                 WHERE z.concluido_em IS NULL ORDER BY z.vencimento, z.id LIMIT 5`),
    db.prepare(`SELECT SUM(vencimento < ?1) AS vencidos, SUM(vencimento >= ?1 AND vencimento <= ?2) AS proximos
                  FROM prazos WHERE concluido_em IS NULL`).bind(hoje, somarDiasSrv(hoje, 7)),
    db.prepare('SELECT COALESCE(SUM(bruto_centavos), 0) AS bruto FROM recebimentos WHERE substr(data, 1, 7) = ?').bind(hoje.slice(0, 7)),
    db.prepare(`SELECT p.id, p.numero_cnj, p.comarca, p.tribunal, p.status,
                  (SELECT COUNT(*) FROM fases f WHERE f.processo_id = p.id AND f.situacao = 'feita') AS feitas,
                  (SELECT COUNT(*) FROM fases f WHERE f.processo_id = p.id AND f.situacao = 'nao_se_aplica') AS nao_aplica
                  FROM processos p WHERE p.status NOT IN ${ENC} ORDER BY p.atualizado_em DESC LIMIT 6`),
    db.prepare(`SELECT id, numero_cnj FROM processos WHERE origem = 'analise' AND conferido_em IS NULL ORDER BY criado_em DESC`),
    db.prepare(`SELECT id, erro, criado_em FROM importacoes WHERE situacao = 'erro' AND origem = 'claude' AND criado_em > ? ORDER BY id DESC LIMIT 5`)
      .bind(iso(new Date(Date.now() - 7 * DIA))),
  ]);
  const st = porStatus.results as any[];
  const total = st.reduce((a, x) => a + x.n, 0);
  const ativos = st.filter((x) => !['concluido', 'encerrado_sem_laudo'].includes(x.status)).reduce((a, x) => a + x.n, 0);
  const pendentes = await pendentesPorProcesso(db);
  const ct = contagem.results[0] as any;
  return c.json({
    hoje, total_processos: total, ativos,
    prazos_proximos: ct?.proximos ?? 0, prazos_vencidos: ct?.vencidos ?? 0,
    honorarios_pendentes: pendentes.reduce((a, p) => a + p.pendente, 0),
    receita_mes: (mes.results[0] as any)?.bruto ?? 0,
    por_status: st, por_uf: porUf.results, proximos_prazos: prazos.results,
    andamento: (andamento.results as any[]).map((p) => {
      const aplicaveis = FASES.length - p.nao_aplica;
      return { ...p, progresso: { feitas: p.feitas, aplicaveis, pct: aplicaveis ? Math.round((p.feitas / aplicaveis) * 100) : 0 } };
    }),
    para_conferir: conferir.results, importacoes_com_erro: importErros.results,
  });
});

// ---------- Etapa 8: cadastro automático a partir da análise ----------
// Formato (JSON) gravado em `importacoes.dados` — o mesmo que a Larissa pode colar em Processos > Importar:
// { "versao": 1,
//   "processo": { "numero_cnj", "uf"?, "tribunal"?, "comarca"?, "vara"?, "tipo_pericia"? (nome), "juiz"?,
//                 "data_nomeacao"?, "status"? (padrão aguardando_aceite), "partes": [{polo, nome}], "advogados": [...] },
//   "prazos": [{ "tipo", "descricao"?, "forma", "data_inicio"?, "dias"?, "data_certa"? }],
//   "observacao"?: texto que vira a primeira anotação do processo }
// Dado que não está nos autos fica de fora (nunca é inventado). Tudo é conferido antes de gravar; com erro, nada é gravado.

async function importarUma(env: Env, imp: any) {
  const c = { env } as unknown as C; // as regras de conferência usam só o banco
  const db = env.DB;
  let d: any;
  try { d = JSON.parse(imp.dados); } catch { throw new Erro(400, 'Os dados não estão no formato JSON.'); }
  if (!d || typeof d !== 'object' || d.versao !== 1 || !d.processo || typeof d.processo !== 'object') {
    throw new Erro(400, 'Formato não reconhecido (esperado versao 1 com "processo").');
  }
  const pr = { ...d.processo };
  const cnj = analisarCNJ(pr.numero_cnj);
  if (cnj.valido) {
    if (!pr.uf && cnj.uf) pr.uf = cnj.uf;
    if (!pr.tribunal && cnj.tribunal) pr.tribunal = cnj.tribunal;
  }
  if (!pr.status) pr.status = 'aguardando_aceite';
  // tipo de perícia pelo nome: usa o existente (sem diferenciar maiúsculas) ou cria
  let tipoNovo: string | null = null;
  if (pr.tipo_pericia) {
    const nome = texto(pr.tipo_pericia, 'Tipo de perícia', LIMITE.curto);
    const t = nome ? await db.prepare('SELECT id FROM tipos_pericia WHERE nome = ?').bind(nome).first() : null;
    if (t) pr.tipo_pericia_id = t.id; else tipoNovo = nome;
  }
  delete pr.tipo_pericia;
  const p = await validarProcesso(c, pr);
  await cnjEmUso(c, p.numero_cnj);
  if (!Array.isArray(d.prazos ?? [])) throw new Erro(400, 'prazos: dados inválidos.');
  const prazos = (d.prazos ?? []).slice(0, 10).map((z: any) => validarPrazo(z));
  const observacao = texto(d.observacao, 'Observação', LIMITE.longo);
  // tudo conferido: grava
  if (tipoNovo) {
    const t = await db.prepare('INSERT INTO tipos_pericia (nome) VALUES (?) ON CONFLICT (nome) DO UPDATE SET nome = nome RETURNING id').bind(tipoNovo).first();
    p.tipo_pericia_id = t.id;
  }
  const ID = '(SELECT id FROM processos WHERE numero_cnj = ?)';
  await db.batch([
    db.prepare(`INSERT INTO processos (numero_cnj, uf, tribunal, comarca, vara, tipo_pericia_id, juiz, data_nomeacao, data_aceitacao, status, origem)
                VALUES (?,?,?,?,?,?,?,?,?,?,'analise')`)
      .bind(p.numero_cnj, p.uf, p.tribunal, p.comarca, p.vara, p.tipo_pericia_id, p.juiz, p.data_nomeacao, p.data_aceitacao, p.status),
    ...gravarFilhos(c, ID, p.numero_cnj, p),
    ...fasesDoCadastro(c, ID, p.numero_cnj, p),
    db.prepare(`INSERT INTO processo_historico (processo_id, acao, detalhes) VALUES (${ID}, 'importado', ?)`)
      .bind(p.numero_cnj, JSON.stringify({ texto: `Processo cadastrado a partir da análise (${imp.origem === 'colado' ? 'código colado no app' : 'pelo Claude'}). Conferir os dados com os autos.` })),
    ...(observacao ? [db.prepare(`INSERT INTO anotacoes (processo_id, texto) VALUES (${ID}, ?)`).bind(p.numero_cnj, observacao)] : []),
  ]);
  const novo = await db.prepare('SELECT id FROM processos WHERE numero_cnj = ?').bind(p.numero_cnj).first();
  for (const z of prazos) {
    const r = await db.prepare(
      `INSERT INTO prazos (processo_id, tipo, descricao, forma, data_inicio, dias, vencimento_calculado, vencimento, ajuste_motivo)
       VALUES (?,?,?,?,?,?,?,?,?) RETURNING id`)
      .bind(novo.id, z.tipo, z.descricao, z.forma, z.data_inicio, z.dias, z.vencimento_calculado, z.vencimento, z.ajuste_motivo).first();
    await db.batch(eventoPrazo(c, r.id, novo.id, 'criado', `Prazo cadastrado pela análise: ${rotuloPrazo(z)}, vence em ${dataBRc(z.vencimento)}.`, null, z.vencimento));
  }
  return novo.id as number;
}

// Processa o que estiver pendente. Roda na rotina de 15 minutos, ao abrir o Painel ou a lista, e ao colar o código.
async function processarImportacoes(env: Env) {
  const db = env.DB;
  const { results } = await db.prepare(`SELECT * FROM importacoes WHERE situacao = 'pendente' ORDER BY id LIMIT 10`).all();
  const feitas: any[] = [];
  for (const imp of results as any[]) {
    // marca antes: duas rodadas ao mesmo tempo não importam o mesmo item duas vezes
    const pega = await db.prepare(`UPDATE importacoes SET situacao = 'erro', erro = 'Em processamento' WHERE id = ? AND situacao = 'pendente'`).bind(imp.id).run();
    if (!pega.meta.changes) continue;
    try {
      const pid = await importarUma(env, imp);
      await db.prepare(`UPDATE importacoes SET situacao = 'importado', processo_id = ?, erro = NULL, processado_em = ? WHERE id = ?`)
        .bind(pid, agora(), imp.id).run();
      feitas.push({ id: imp.id, situacao: 'importado', processo_id: pid });
    } catch (e: any) {
      const msg = e instanceof Erro ? e.message : 'Erro inesperado ao importar.';
      if (!(e instanceof Erro)) console.error(e);
      await db.prepare(`UPDATE importacoes SET situacao = 'erro', erro = ?, processado_em = ? WHERE id = ?`).bind(msg, agora(), imp.id).run();
      feitas.push({ id: imp.id, situacao: 'erro', erro: msg });
    }
  }
  return feitas;
}

app.get('/api/importacoes', async (c) => {
  await processarImportacoes(c.env);
  const { results } = await c.env.DB.prepare(
    `SELECT i.id, i.origem, i.situacao, i.processo_id, i.erro, i.criado_em, i.processado_em, p.numero_cnj
       FROM importacoes i LEFT JOIN processos p ON p.id = i.processo_id ORDER BY i.id DESC LIMIT 20`).all();
  return c.json({ importacoes: results });
});
// Plano B: a Larissa cola o código gerado pelo Claude.
app.post('/api/importacoes', async (c) => {
  const d = await corpo(c);
  const dados = typeof d.codigo === 'string' ? d.codigo.trim() : '';
  if (!dados) throw new Erro(400, 'Cole o código de importação.');
  if (dados.length > 50000) throw new Erro(400, 'Código grande demais.');
  const r = await c.env.DB.prepare(`INSERT INTO importacoes (origem, dados) VALUES ('colado', ?) RETURNING id`).bind(dados).first();
  const feitas = await processarImportacoes(c.env);
  const esta = feitas.find((f) => f.id === r.id);
  if (esta?.situacao === 'erro') {
    // ela já vê o erro na hora, na própria tela; o registro só serviria de entulho na lista
    await c.env.DB.prepare(`DELETE FROM importacoes WHERE id = ?`).bind(r.id).run();
    throw new Erro(400, `Não foi importado: ${esta.erro}`);
  }
  return c.json(esta ?? { id: r.id, situacao: 'pendente' }, 201);
});
app.post('/api/importacoes/:iid/descartar', async (c) => {
  const iid = idNum(c.req.param('iid'));
  await c.env.DB.prepare(`DELETE FROM importacoes WHERE id = ? AND situacao = 'erro'`).bind(iid).run();
  return c.json({ ok: true });
});

// ---------- Etapa 9: cópia de segurança ----------
// Tudo o que a Larissa lançou. Ficam de fora: senha, sessões, links de acesso, aparelhos dos avisos e chaves do app.
const TABELAS_COPIA: [string, string][] = [
  ['usuarios', 'SELECT id, nome, email, criado_em, ultimo_acesso_em FROM usuarios'],
  ['tipos_pericia', 'SELECT * FROM tipos_pericia'],
  ['processos', 'SELECT * FROM processos'],
  ['partes', 'SELECT * FROM partes'],
  ['advogados', 'SELECT * FROM advogados'],
  ['anotacoes', 'SELECT * FROM anotacoes'],
  ['processo_historico', 'SELECT * FROM processo_historico'],
  ['prazos', 'SELECT * FROM prazos'],
  ['prazo_eventos', 'SELECT * FROM prazo_eventos'],
  ['fases', 'SELECT * FROM fases'],
  ['honorarios_valores', 'SELECT * FROM honorarios_valores'],
  ['parcelas', 'SELECT * FROM parcelas'],
  ['recebimentos', 'SELECT * FROM recebimentos'],
  ['baixas', 'SELECT * FROM baixas'],
  ['importacoes', 'SELECT * FROM importacoes'],
  ['auditoria', 'SELECT * FROM auditoria'],
];
app.get('/api/copia', async (c) => {
  const res = await c.env.DB.batch(TABELAS_COPIA.map(([, sql]) => c.env.DB.prepare(sql)));
  const copia: Record<string, unknown> = { app: 'Perícias · Larissa Mendes', gerada_em: agora(), versao: 1 };
  TABELAS_COPIA.forEach(([nome], i) => { copia[nome] = res[i].results; });
  await auditar(c, 'copia_baixada', c.get('u').id);
  return new Response(JSON.stringify(copia, null, 1), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="pericias-copia-${hojeBRc()}.json"`,
      'Cache-Control': 'no-store',
    },
  });
});

// ---------- Etapa 4: avisos de prazo ----------
// O servidor manda um aviso VAZIO, assinado com a chave do app (VAPID), ao serviço de notificações do aparelho
// (Apple, Google, Microsoft, Mozilla). O aparelho acorda, pergunta ao app o que avisar e mostra a notificação.
// Assim nenhum dado de processo passa pelo serviço de notificações. É o mesmo método do app da Nova Forma.

const MARCOS = [7, 3, 1, 0];       // dias antes do vencimento
const HORA_AVISOS = 10;            // nunca antes das 10h de Brasília
const b64url = (b: Uint8Array) => b64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const horaBR = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));

async function lerConfig(db: any, chave: string) {
  return (await db.prepare('SELECT valor FROM configuracoes WHERE chave = ?').bind(chave).first())?.valor ?? null;
}
async function gravarConfig(db: any, chave: string, valor: string) {
  await db.prepare('INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT (chave) DO UPDATE SET valor = excluded.valor')
    .bind(chave, valor).run();
}
async function chavesAvisos(db: any) {
  const lida = await lerConfig(db, 'avisos_vapid');
  if (lida) return JSON.parse(lida);
  const par: any = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publico = b64url(new Uint8Array(await crypto.subtle.exportKey('raw', par.publicKey) as ArrayBuffer));
  const privado = await crypto.subtle.exportKey('jwk', par.privateKey);
  // dois pedidos ao mesmo tempo: vale a chave que foi gravada primeiro
  await db.prepare("INSERT OR IGNORE INTO configuracoes (chave, valor) VALUES ('avisos_vapid', ?)")
    .bind(JSON.stringify({ publico, privado })).run();
  return JSON.parse(await lerConfig(db, 'avisos_vapid'));
}
async function assinarVapid(chaves: any, publicoAlvo: string, contato: string) {
  const cabecalho = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const dados = b64url(enc.encode(JSON.stringify({ aud: publicoAlvo, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contato })));
  const { key_ops: _k, ext: _e, ...jwk } = chaves.privado;
  const chave = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const assinatura = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, chave, enc.encode(`${cabecalho}.${dados}`));
  return `${cabecalho}.${dados}.${b64url(new Uint8Array(assinatura))}`;
}
const enderecoAvisoValido = (v: unknown) => typeof v === 'string' && v.length <= 1000 &&
  (/^https:\/\/[^\s/]+\/\S+$/.test(v) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/\S+$/.test(v));

// Manda o aviso a cada aparelho. Aparelho que o serviço diz não existir mais (404 ou 410) sai da lista.
async function enviarAvisos(env: Env) {
  const db = env.DB;
  const { results: inscricoes } = await db.prepare('SELECT id, endpoint FROM avisos_inscricoes').all();
  let enviados = 0, falhas = 0;
  if (!inscricoes.length) return { enviados, falhas, aparelhos: 0 };
  const chaves = await chavesAvisos(db);
  // contato exigido pelo serviço de avisos: o próprio endereço do app (gravado quando um aparelho liga os avisos)
  const origem = await lerConfig(db, 'avisos_origem');
  const contato = typeof origem === 'string' && /^https?:\/\//.test(origem) ? origem : 'https://pericias-app.workers.dev';
  const assinaturas = new Map<string, string>();
  const ops: any[] = [];
  for (const i of inscricoes as any[]) {
    const alvo = new URL(i.endpoint).origin;
    if (!assinaturas.has(alvo)) assinaturas.set(alvo, await assinarVapid(chaves, alvo, contato));
    let status = 0;
    try {
      const r = await fetch(i.endpoint, {
        method: 'POST', body: '',
        headers: { TTL: '43200', Urgency: 'high', Authorization: `vapid t=${assinaturas.get(alvo)}, k=${chaves.publico}` },
      });
      status = r.status;
    } catch { /* serviço sem resposta: conta como falha */ }
    if (status >= 200 && status < 300) {
      enviados++;
      ops.push(db.prepare('UPDATE avisos_inscricoes SET falhas = 0, ultimo_aviso_em = ? WHERE id = ?').bind(agora(), i.id));
    } else {
      falhas++;
      ops.push(status === 404 || status === 410
        ? db.prepare('DELETE FROM avisos_inscricoes WHERE id = ?').bind(i.id)
        : db.prepare('UPDATE avisos_inscricoes SET falhas = falhas + 1 WHERE id = ?').bind(i.id));
    }
  }
  ops.push(db.prepare('DELETE FROM avisos_inscricoes WHERE falhas >= 30'));
  await db.batch(ops);
  return { enviados, falhas, aparelhos: inscricoes.length };
}

// Prazos que pedem aviso hoje: 7, 3, 1 ou 0 dias antes, ou já vencidos (todo dia, até concluir).
async function prazosDoDia(db: any, hoje: string) {
  const { results } = await db.prepare(
    `SELECT z.id, z.processo_id, z.tipo, z.descricao, z.vencimento, p.numero_cnj, p.comarca, p.tribunal
       FROM prazos z JOIN processos p ON p.id = z.processo_id
      WHERE z.concluido_em IS NULL AND z.vencimento <= ?
      ORDER BY z.vencimento, z.id`).bind(somarDiasSrv(hoje, 7)).all();
  return (results as any[]).map((z) => {
    const n = Math.round((Date.parse(z.vencimento) - Date.parse(hoje)) / 864e5);
    const chave = n < 0 ? `${z.vencimento}:atraso:${hoje}` : MARCOS.includes(n) ? `${z.vencimento}:${n}` : null;
    return { ...z, n, chave };
  }).filter((z) => z.chave);
}
const somarDiasSrv = (s: string, n: number) => new Date(Date.parse(s) + n * 864e5).toISOString().slice(0, 10);
function textoDoAviso(z: any) {
  const titulo = z.n < 0 ? (z.n === -1 ? 'Prazo venceu ontem' : `Prazo vencido há ${-z.n} dias`)
    : z.n === 0 ? 'Prazo vence HOJE' : z.n === 1 ? 'Prazo vence amanhã' : `Prazo vence em ${z.n} dias`;
  const corpo = [rotuloPrazo(z), formatarCNJ(z.numero_cnj), z.comarca || z.tribunal].filter(Boolean).join(' · ');
  return { titulo, texto: `${corpo}. Vencimento: ${dataBRc(z.vencimento)}.` };
}

// A cada 15 minutos (rotina agendada do Cloudflare). Marca antes de mandar: se o envio cair no meio,
// ninguém recebe o mesmo aviso duas vezes.
async function avisarPrazos(env: Env) {
  if (horaBR() < HORA_AVISOS) return { pendentes: 0 };
  const db = env.DB;
  const hoje = hojeBRc();
  const lista = await prazosDoDia(db, hoje);
  if (!lista.length) return { pendentes: 0 };
  const { results: ja } = await db.prepare(
    'SELECT prazo_id, chave FROM avisos_enviados WHERE prazo_id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(lista.map((z) => z.id))).all();
  const feitos = new Set((ja as any[]).map((x) => `${x.prazo_id}|${x.chave}`));
  const novos = lista.filter((z) => !feitos.has(`${z.id}|${z.chave}`));
  if (!novos.length) return { pendentes: 0 };
  await db.batch(novos.map((z) => db.prepare('INSERT OR IGNORE INTO avisos_enviados (prazo_id, chave) VALUES (?, ?)').bind(z.id, z.chave)));
  return { pendentes: novos.length, ...(await enviarAvisos(env)) };
}

app.get('/api/avisos', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT id, aparelho, criado_em, ultimo_aviso_em FROM avisos_inscricoes ORDER BY id').all();
  return c.json({ inscricoes: results, chave: (await chavesAvisos(c.env.DB)).publico });
});
app.post('/api/avisos/inscricoes', async (c) => {
  const d = await corpo(c);
  const endpoint = d.endpoint, p256dh = d.keys?.p256dh, auth = d.keys?.auth;
  if (!enderecoAvisoValido(endpoint) || typeof p256dh !== 'string' || typeof auth !== 'string' ||
      !/^[A-Za-z0-9_-]{40,200}$/.test(p256dh) || !/^[A-Za-z0-9_-]{8,100}$/.test(auth)) {
    throw new Erro(400, 'Inscrição de avisos inválida.');
  }
  const aparelho = typeof d.aparelho === 'string' ? d.aparelho.trim().slice(0, 80) || null : null;
  const db = c.env.DB;
  const antes = await db.prepare('SELECT 1 FROM avisos_inscricoes WHERE endpoint = ?').bind(endpoint).first();
  await db.prepare(`INSERT INTO avisos_inscricoes (endpoint, p256dh, auth, aparelho) VALUES (?, ?, ?, ?)
                    ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
                      aparelho = excluded.aparelho, falhas = 0`).bind(endpoint, p256dh, auth, aparelho).run();
  await gravarConfig(db, 'avisos_origem', new URL(c.req.url).origin);
  if (!antes) await auditar(c, 'avisos_ligados', c.get('u').id, { aparelho });
  return c.json({ ok: true }, 201);
});
app.post('/api/avisos/inscricoes/remover', async (c) => {
  const d = await corpo(c);
  if (d.id != null) {
    await c.env.DB.prepare('DELETE FROM avisos_inscricoes WHERE id = ?').bind(Number(d.id)).run();
  } else if (typeof d.endpoint === 'string') {
    await c.env.DB.prepare('DELETE FROM avisos_inscricoes WHERE endpoint = ?').bind(d.endpoint).run();
  } else throw new Erro(400, 'Inscrição de avisos inválida.');
  await auditar(c, 'avisos_desligados', c.get('u').id);
  return c.json({ ok: true });
});
app.post('/api/avisos/teste', async (c) => {
  const db = c.env.DB;
  if (!await db.prepare('SELECT 1 FROM avisos_inscricoes LIMIT 1').first()) {
    throw new Erro(409, 'Ligue os avisos neste aparelho antes de mandar o teste.');
  }
  await gravarConfig(db, 'avisos_teste', agora());
  return c.json(await enviarAvisos(c.env));
});
// O aparelho pergunta o que mostrar quando o aviso chega.
app.get('/api/avisos/agora', async (c) => {
  const db = c.env.DB;
  const hoje = hojeBRc();
  const avisos: any[] = horaBR() >= HORA_AVISOS
    ? (await prazosDoDia(db, hoje)).map((z) => ({ id: `${z.id}|${z.chave}`, ...textoDoAviso(z),
        url: `/#/processos/${z.processo_id}/prazos`, tag: `prazo-${z.id}` }))
    : [];
  const teste = await lerConfig(db, 'avisos_teste');
  if (teste && Date.now() - Date.parse(teste) < 3 * 6e4) {
    avisos.unshift({ id: `teste|${teste}`, titulo: 'Avisos ligados', tag: 'teste', url: '/#/prazos',
      texto: 'Este aparelho vai receber os avisos de prazo: 7, 3 e 1 dia antes, no dia do vencimento e enquanto estiver vencido.' });
  }
  return c.json({ avisos: avisos.slice(0, 5), total: avisos.length });
});

// ---------- Calendário do iPhone (assinatura) ----------
// Endereço privado com um código longo; mostra só tipo do prazo e número do processo. Nenhum nome de parte.

app.get('/api/calendario', async (c) => {
  const token = await lerConfig(c.env.DB, 'calendario_token');
  return c.json({ caminho: token ? `/cal/${token}.ics` : null });
});
app.post('/api/calendario/novo', async (c) => {
  const token = novoToken();
  await gravarConfig(c.env.DB, 'calendario_token', token);
  await auditar(c, 'calendario_endereco_novo', c.get('u').id);
  return c.json({ caminho: `/cal/${token}.ics` });
});
app.post('/api/calendario/desligar', async (c) => {
  await c.env.DB.prepare("DELETE FROM configuracoes WHERE chave = 'calendario_token'").run();
  await auditar(c, 'calendario_desligado', c.get('u').id);
  return c.json({ ok: true });
});

app.all('/api/*', (c) => c.json({ erro: 'Endereço não encontrado.' }, 404));

const escIcs = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
// Linhas de no máximo 75 bytes (regra do formato de calendário).
function dobrarIcs(linha: string) {
  const partes: string[] = [];
  let atual = '';
  for (const ch of linha) {
    if (enc.encode(atual + ch).length > (partes.length ? 74 : 75)) { partes.push(atual); atual = ch; } else atual += ch;
  }
  partes.push(atual);
  return partes.join('\r\n ');
}
app.get('/cal/:arquivo', async (c) => {
  const m = /^([A-Za-z0-9_-]{30,100})\.ics$/.exec(c.req.param('arquivo'));
  const guardado = await lerConfig(c.env.DB, 'calendario_token');
  if (!m || !guardado || m[1].length !== guardado.length) return c.text('Calendário não encontrado.', 404);
  let dif = 0;
  for (let i = 0; i < guardado.length; i++) dif |= guardado.charCodeAt(i) ^ m[1].charCodeAt(i);
  if (dif) return c.text('Calendário não encontrado.', 404);
  const { results } = await c.env.DB.prepare(
    `SELECT z.id, z.processo_id, z.tipo, z.descricao, z.vencimento, z.atualizado_em, p.numero_cnj
       FROM prazos z JOIN processos p ON p.id = z.processo_id WHERE z.concluido_em IS NULL ORDER BY z.vencimento`).all();
  const origem = new URL(c.req.url).origin;
  const carimbo = agora().replace(/[-:]/g, '');
  const linhas = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Larissa Mendes//Pericias//PT-BR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Prazos · Perícias', 'X-WR-TIMEZONE:America/Sao_Paulo',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
  ];
  for (const z of results as any[]) {
    const dia = z.vencimento.replace(/-/g, '');
    const fim = somarDiasSrv(z.vencimento, 1).replace(/-/g, '');
    linhas.push('BEGIN:VEVENT', `UID:prazo-${z.id}@pericias-app`, `DTSTAMP:${carimbo}`,
      `DTSTART;VALUE=DATE:${dia}`, `DTEND;VALUE=DATE:${fim}`,
      `SUMMARY:${escIcs(`Prazo: ${rotuloPrazo(z)} — ${formatarCNJ(z.numero_cnj)}`)}`,
      `DESCRIPTION:${escIcs(`Vence em ${dataBRc(z.vencimento)}. Abra o app para ver o processo.`)}`,
      `URL:${origem}/#/processos/${z.processo_id}/prazos`, 'TRANSP:TRANSPARENT',
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escIcs(`Prazo vence hoje: ${rotuloPrazo(z)}`)}`, 'TRIGGER:PT10H', 'END:VALARM',
      'END:VEVENT');
  }
  linhas.push('END:VCALENDAR');
  return new Response(linhas.map(dobrarIcs).join('\r\n') + '\r\n', {
    headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
});

export default {
  fetch: app.fetch,
  // a cada 15 minutos: primeiro os cadastros vindos da análise, depois os avisos (assim os prazos novos já avisam)
  scheduled: (_e: unknown, env: Env, ctx: { waitUntil: (p: Promise<unknown>) => void }) => {
    ctx.waitUntil(processarImportacoes(env).catch((e) => console.error(e)).then(() => avisarPrazos(env)));
  },
};
