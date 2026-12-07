// Perícias — telas de processos (Etapa 2): lista por estado, cadastro/edição, página do processo e histórico.
import { html, useState, useEffect, useMemo } from './vendor/preact-htm.js';
import {
  UFS, NOME_UF, STATUS, NOME_STATUS, STATUS_ENCERRADOS, POLOS, NOME_POLO,
  analisarCNJ, mascararCNJ, formatarCNJ, soDigitos, dataBR,
} from './comum.js';
import { api } from './api.js';
import { PrazosDoProcesso } from './prazos.js';
import { FasesDoProcesso, BarraProgresso } from './fases.js';
import { FinanceiroDoProcesso } from './financeiro.js';

// ---------- utilidades ----------

const quandoBR = (iso) => new Date(iso).toLocaleString('pt-BR', {
  timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});
const semAcento = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const nomesPolo = (partes, polo) => partes.filter((p) => p.polo === polo).map((p) => p.nome);
function resumoPartes(partes) {
  const a = nomesPolo(partes, 'autor'), r = nomesPolo(partes, 'reu');
  const um = (l) => (l.length ? l[0] + (l.length > 1 ? ` e outros (${l.length})` : '') : '');
  return [um(a), um(r)].filter(Boolean).join(' × ');
}

export const Status = ({ s }) => html`<span class=${`status st-${s}`}>${NOME_STATUS[s] ?? s}</span>`;
const Erro = ({ msg }) => (msg ? html`<div class="erro" role="alert">${msg}</div>` : null);

function useCarregar(url, deps = []) {
  const [estado, setEstado] = useState({ dados: null, erro: '' });
  const carregar = () => api(url).then((dados) => setEstado({ dados, erro: '' })).catch((x) => setEstado({ dados: null, erro: x.message }));
  useEffect(() => { setEstado({ dados: null, erro: '' }); carregar(); }, deps);
  return [estado, carregar];
}

// ---------- lista ----------

export function ListaProcessos() {
  const [{ dados, erro }] = useCarregar('/api/processos');
  const [busca, setBusca] = useState('');
  const [filtro, setFiltro] = useState('todos');

  const grupos = useMemo(() => {
    if (!dados) return [];
    const termo = semAcento(busca.trim());
    const digitos = soDigitos(busca);
    const lista = dados.processos.filter((p) => {
      if (filtro === 'ativos' && STATUS_ENCERRADOS.includes(p.status)) return false;
      if (filtro !== 'todos' && filtro !== 'ativos' && p.status !== filtro) return false;
      if (!termo) return true;
      if (digitos.length >= 4 && /^[\d.\-\s]+$/.test(busca.trim())) return p.numero_cnj.includes(digitos);
      const alvo = semAcento([p.comarca, p.vara, p.tribunal, p.tipo_pericia, NOME_UF[p.uf], ...p.partes.map((x) => x.nome)].join(' '));
      return alvo.includes(termo);
    });
    const porUf = {};
    for (const p of lista) (porUf[p.uf] ??= []).push(p);
    // ativos primeiro; dentro de cada grupo, os mais recentes primeiro
    const peso = (p) => (STATUS_ENCERRADOS.includes(p.status) ? 1 : 0);
    return Object.keys(porUf).sort((a, b) => NOME_UF[a].localeCompare(NOME_UF[b], 'pt-BR'))
      .map((uf) => [uf, porUf[uf].sort((a, b) => peso(a) - peso(b) || b.atualizado_em.localeCompare(a.atualizado_em))]);
  }, [dados, busca, filtro]);

  const total = dados?.processos.length ?? 0;
  const mostrados = grupos.reduce((n, [, l]) => n + l.length, 0);
  return html`<div>
    <div class="barra-titulo">
      <h1>Processos</h1>
      <a class="botao" href="#/processos/novo">+ Novo processo</a>
    </div>
    <${Erro} msg=${erro} />
    ${!dados && !erro && html`<p class="carregando">Carregando…</p>`}
    ${dados && total === 0 && html`<div class="cartao vazio">
      <p><strong>Nenhum processo cadastrado ainda.</strong></p>
      <p class="discreto">Comece pelo botão "Novo processo". Os processos aparecem aqui separados por estado.</p>
      <a class="link" href="#/processos/importar">Importar da análise ›</a>
    </div>`}
    ${dados && total > 0 && html`
      <div class="filtros">
        <input type="search" placeholder="Buscar por número, parte ou comarca" value=${busca}
          onInput=${(e) => setBusca(e.currentTarget.value)} aria-label="Buscar processos" />
        <select value=${filtro} onChange=${(e) => setFiltro(e.currentTarget.value)} aria-label="Filtrar por status">
          <option value="todos">Todos os status</option>
          <option value="ativos">Só os ativos</option>
          ${STATUS.map(([v, n]) => html`<option value=${v}>${n}</option>`)}
        </select>
      </div>
      <div class="linha-contagem">
        <p class="discreto contagem">${mostrados === total ? `${total} processo(s)` : `${mostrados} de ${total} processo(s)`}</p>
        <a class="link" href="#/processos/importar">Importar da análise ›</a>
      </div>
      ${grupos.length === 0 && html`<div class="cartao"><p class="discreto">Nenhum processo encontrado com esse filtro.</p></div>`}
      ${grupos.map(([uf, lista]) => html`<section class="grupo-uf">
        <h2>${NOME_UF[uf]} <span class="discreto">· ${uf} · ${lista.length}</span></h2>
        ${lista.map((p) => html`<a class="proc" href=${`#/processos/${p.id}`}>
          <div class="proc-topo">
            <span class="proc-num">${formatarCNJ(p.numero_cnj)}</span>
            <${Status} s=${p.status} />
          </div>
          ${p.origem === 'analise' && !p.conferido_em && html`<span class="selo-conferir">Conferir</span>`}
          <div class="proc-partes">${resumoPartes(p.partes) || html`<span class="discreto">Partes não informadas</span>`}</div>
          <div class="discreto">${[p.tribunal, p.comarca, p.vara].filter(Boolean).join(' · ')}</div>
          ${p.tipo_pericia && html`<div class="discreto">${p.tipo_pericia}</div>`}
        </a>`)}
      </section>`)}`}
  </div>`;
}

// ---------- cadastro e edição ----------

const VAZIO = {
  numero_cnj: '', uf: '', tribunal: '', comarca: '', vara: '', tipo_pericia_id: '', juiz: '',
  data_nomeacao: '', data_aceitacao: '', status: 'aguardando_aceite',
  partes: [{ polo: 'autor', nome: '' }, { polo: 'reu', nome: '' }], advogados: [],
};
const ADV_VAZIO = { nome: '', oab: '', polo: '', email: '', telefone: '' };

export function FormProcesso({ id }) {
  const [f, setF] = useState(id ? null : VAZIO);
  const [tipos, setTipos] = useState([]);
  const [opcoes, setOpcoes] = useState({ comarcas: [], varas: [], juizes: [] });
  const [novoTipo, setNovoTipo] = useState('');
  const [erro, setErro] = useState('');
  const [existente, setExistente] = useState(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    api('/api/tipos-pericia').then((d) => setTipos(d.tipos)).catch(() => {});
    api('/api/processos/opcoes').then(setOpcoes).catch(() => {});
    if (id) {
      api(`/api/processos/${id}`).then(({ processo: p }) => setF({
        ...VAZIO, ...Object.fromEntries(Object.keys(VAZIO).map((k) => [k, p[k] ?? VAZIO[k]])),
        numero_cnj: formatarCNJ(p.numero_cnj), tipo_pericia_id: p.tipo_pericia_id ? String(p.tipo_pericia_id) : '',
        partes: p.partes.length ? p.partes : VAZIO.partes,
        advogados: p.advogados.map((a) => ({ ...ADV_VAZIO, ...Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v ?? ''])) })),
      })).catch((x) => setErro(x.message));
    }
  }, [id]);

  if (!f) return html`<div><${Erro} msg=${erro} />${!erro && html`<p class="carregando">Carregando…</p>`}</div>`;

  const muda = (campo) => (e) => setF({ ...f, [campo]: e.currentTarget.value });
  const cnj = analisarCNJ(f.numero_cnj);
  const digitos = soDigitos(f.numero_cnj).length;
  const mudaNumero = (e) => {
    const numero_cnj = mascararCNJ(e.currentTarget.value);
    e.currentTarget.value = numero_cnj;
    const r = analisarCNJ(numero_cnj);
    setF({ ...f, numero_cnj, ...(r.valido && r.uf ? { uf: r.uf } : {}), ...(r.valido && r.tribunal ? { tribunal: r.tribunal } : {}) });
  };
  const linha = (lista, i, campo) => (e) => {
    const nova = f[lista].map((x, j) => (j === i ? { ...x, [campo]: e.currentTarget.value } : x));
    setF({ ...f, [lista]: nova });
  };
  const tirar = (lista, i) => setF({ ...f, [lista]: f[lista].filter((_, j) => j !== i) });
  const por = (lista, item) => setF({ ...f, [lista]: [...f[lista], { ...item }] });

  const salvar = async (e) => {
    e.preventDefault();
    setErro(''); setExistente(null);
    if (!cnj.valido) return setErro(`Número do processo: ${cnj.erro}`);
    if (!f.uf) return setErro('Escolha o estado do processo.');
    setSalvando(true);
    try {
      let tipo = f.tipo_pericia_id;
      if (tipo === '__novo') {
        if (!novoTipo.trim()) throw new Error('Escreva o nome do novo tipo de perícia.');
        tipo = String((await api('/api/tipos-pericia', { method: 'POST', body: { nome: novoTipo } })).id);
      }
      const corpo = { ...f, tipo_pericia_id: tipo || null };
      const r = id
        ? await api(`/api/processos/${id}`, { method: 'PUT', body: corpo })
        : await api('/api/processos', { method: 'POST', body: corpo });
      location.hash = `/processos/${r.id}`;
    } catch (x) {
      setErro(x.message);
      if (x.dados?.existente) setExistente(x.dados.existente);
      setSalvando(false);
      scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return html`<form onSubmit=${salvar} novalidate>
    <a class="voltar" href=${id ? `#/processos/${id}` : '#/processos'}>‹ ${id ? 'Voltar ao processo' : 'Processos'}</a>
    <h1>${id ? 'Editar processo' : 'Novo processo'}</h1>
    <${Erro} msg=${erro} />
    ${existente && html`<p><a class="botao secundario" href=${`#/processos/${existente}`}>Abrir o processo já cadastrado</a></p>`}

    <div class="cartao">
      <h2>Identificação</h2>
      <div class="campo">
        <label for="cnj">Número do processo (CNJ)</label>
        <input id="cnj" inputmode="numeric" autocomplete="off" placeholder="0000000-00.0000.0.00.0000"
          value=${f.numero_cnj} onInput=${mudaNumero} required />
        ${cnj.valido
          ? html`<p class="dica ok-texto">✓ Número conferido${cnj.tribunal ? ` · ${cnj.tribunal}` : ''}${cnj.uf ? ` · ${NOME_UF[cnj.uf]}` : ''}</p>`
          : digitos === 20 ? html`<p class="dica erro-texto">${cnj.erro}</p>`
          : html`<p class="dica">Cole ou digite o número. A pontuação entra sozinha.</p>`}
      </div>
      <div class="grade">
        <div class="campo">
          <label for="uf">Estado</label>
          <select id="uf" value=${f.uf} onChange=${muda('uf')} required>
            <option value="">Escolha…</option>
            ${UFS.map(([uf, nome]) => html`<option value=${uf}>${nome} (${uf})</option>`)}
          </select>
        </div>
        <div class="campo">
          <label for="tribunal">Tribunal</label>
          <input id="tribunal" value=${f.tribunal} onInput=${muda('tribunal')} maxlength="40" />
        </div>
        <div class="campo">
          <label for="comarca">Comarca</label>
          <input id="comarca" list="l-comarcas" value=${f.comarca} onInput=${muda('comarca')} maxlength="120" />
        </div>
        <div class="campo">
          <label for="vara">Vara</label>
          <input id="vara" list="l-varas" value=${f.vara} onInput=${muda('vara')} maxlength="120" placeholder="Ex.: 2ª Vara Cível" />
        </div>
        <div class="campo">
          <label for="juiz">Juiz responsável</label>
          <input id="juiz" list="l-juizes" value=${f.juiz} onInput=${muda('juiz')} maxlength="120" />
        </div>
        <div class="campo">
          <label for="tipo">Tipo de perícia</label>
          <select id="tipo" value=${f.tipo_pericia_id} onChange=${muda('tipo_pericia_id')}>
            <option value="">Não informado</option>
            ${tipos.map((t) => html`<option value=${String(t.id)}>${t.nome}</option>`)}
            <option value="__novo">+ Outro tipo…</option>
          </select>
          ${f.tipo_pericia_id === '__novo' && html`<input class="mt" placeholder="Nome do novo tipo" value=${novoTipo}
            onInput=${(e) => setNovoTipo(e.currentTarget.value)} maxlength="120" aria-label="Nome do novo tipo de perícia" />`}
        </div>
      </div>
      <datalist id="l-comarcas">${opcoes.comarcas.map((v) => html`<option value=${v} />`)}</datalist>
      <datalist id="l-varas">${opcoes.varas.map((v) => html`<option value=${v} />`)}</datalist>
      <datalist id="l-juizes">${opcoes.juizes.map((v) => html`<option value=${v} />`)}</datalist>
    </div>

    <div class="cartao">
      <h2>Datas e situação</h2>
      <p class="discreto">Ao cadastrar, as fases Nomeação e Aceitação/Honorários já ficam feitas, com estas datas.</p>
      <div class="grade">
        <div class="campo">
          <label for="dn">Data de nomeação</label>
          <input id="dn" type="date" value=${f.data_nomeacao} onInput=${muda('data_nomeacao')} />
        </div>
        <div class="campo">
          <label for="da">Data de aceitação</label>
          <input id="da" type="date" value=${f.data_aceitacao} onInput=${muda('data_aceitacao')} />
        </div>
        <div class="campo">
          <label for="st">Status</label>
          <select id="st" value=${f.status} onChange=${muda('status')}>
            ${STATUS.map(([v, n]) => html`<option value=${v}>${n}</option>`)}
          </select>
        </div>
      </div>
    </div>

    <div class="cartao">
      <h2>Partes</h2>
      ${f.partes.map((p, i) => html`<div class="repetida">
        <select value=${p.polo} onChange=${linha('partes', i, 'polo')} aria-label="Polo da parte">
          ${POLOS.map(([v, n]) => html`<option value=${v}>${n}</option>`)}
        </select>
        <input value=${p.nome} onInput=${linha('partes', i, 'nome')} placeholder="Nome da parte" maxlength="200" aria-label="Nome da parte" />
        <button type="button" class="tirar" onClick=${() => tirar('partes', i)} aria-label="Remover esta parte">×</button>
      </div>`)}
      <button type="button" class="botao secundario pequeno" onClick=${() => por('partes', { polo: 'autor', nome: '' })}>+ Parte</button>
    </div>

    <div class="cartao">
      <h2>Advogados e contatos</h2>
      ${f.advogados.length === 0 && html`<p class="discreto">Nenhum advogado informado.</p>`}
      ${f.advogados.map((a, i) => html`<div class="bloco-adv">
        <div class="repetida">
          <input value=${a.nome} onInput=${linha('advogados', i, 'nome')} placeholder="Nome do advogado" maxlength="200" aria-label="Nome do advogado" />
          <button type="button" class="tirar" onClick=${() => tirar('advogados', i)} aria-label="Remover este advogado">×</button>
        </div>
        <div class="grade">
          <input value=${a.oab} onInput=${linha('advogados', i, 'oab')} placeholder="OAB (ex.: DF 12345)" maxlength="40" aria-label="OAB" />
          <select value=${a.polo} onChange=${linha('advogados', i, 'polo')} aria-label="Parte que representa">
            <option value="">Representa…</option>
            ${POLOS.map(([v, n]) => html`<option value=${v}>${n}</option>`)}
          </select>
          <input type="email" inputmode="email" autocapitalize="none" value=${a.email} onInput=${linha('advogados', i, 'email')} placeholder="E-mail" maxlength="120" aria-label="E-mail do advogado" />
          <input type="tel" value=${a.telefone} onInput=${linha('advogados', i, 'telefone')} placeholder="Telefone" maxlength="40" aria-label="Telefone do advogado" />
        </div>
      </div>`)}
      <button type="button" class="botao secundario pequeno" onClick=${() => por('advogados', ADV_VAZIO)}>+ Advogado</button>
    </div>

    <div class="acoes-form">
      <button class="botao" type="submit" disabled=${salvando}>${salvando ? 'Salvando…' : id ? 'Salvar alterações' : 'Cadastrar processo'}</button>
      <a class="botao secundario" href=${id ? `#/processos/${id}` : '#/processos'}>Cancelar</a>
    </div>
  </form>`;
}

// ---------- página do processo ----------

const ABAS = [['resumo', 'Resumo'], ['prazos', 'Prazos'], ['fases', 'Fases'], ['financeiro', 'Financeiro'], ['historico', 'Histórico']];
const EM_BREVE = {
};

export function DetalheProcesso({ id, aba = 'resumo' }) {
  const [{ dados, erro }, recarregar] = useCarregar(`/api/processos/${id}`, [id]);
  const [msg, setMsg] = useState('');
  if (erro) return html`<div><a class="voltar" href="#/processos">‹ Processos</a><${Erro} msg=${erro} /></div>`;
  if (!dados) return html`<p class="carregando">Carregando…</p>`;
  const p = dados.processo;
  const atual = ABAS.some(([a]) => a === aba) ? aba : 'resumo';

  const conferir = async () => { await api(`/api/processos/${id}/conferido`, { method: 'POST' }); recarregar(); };
  const copiar = async () => {
    try { await navigator.clipboard.writeText(formatarCNJ(p.numero_cnj)); setMsg('Número copiado.'); } catch { setMsg(''); }
    setTimeout(() => setMsg(''), 2000);
  };

  return html`<div>
    <a class="voltar" href="#/processos">‹ Processos</a>
    <div class="cabeca-proc">
      <div>
        <h1 class="proc-num grande">${formatarCNJ(p.numero_cnj)}</h1>
        <p class="discreto">${[p.tribunal, p.comarca, p.vara].filter(Boolean).join(' · ') || NOME_UF[p.uf]}</p>
        <a href=${`#/processos/${id}/fases`} class="sem-sublinhado"><${BarraProgresso} p=${dados.fases} compacta /></a>
      </div>
      <div class="cabeca-acoes">
        <${Status} s=${p.status} />
        <button class="botao secundario pequeno" onClick=${copiar}>${msg || 'Copiar número'}</button>
      </div>
    </div>
    ${p.origem === 'analise' && !p.conferido_em && html`<div class="aviso-conferir">
      <div><strong>Veio da análise — conferir.</strong> Confira os dados com os autos antes de confiar neles.</div>
      <button class="botao pequeno" onClick=${conferir}>Conferido</button>
    </div>`}
    <nav class="abas" aria-label="Seções do processo">
      ${ABAS.map(([a, n]) => html`<a href=${`#/processos/${id}/${a}`} class=${a === atual ? 'ativa' : ''}
        aria-current=${a === atual ? 'page' : undefined}>${n}</a>`)}
    </nav>
    ${atual === 'resumo' && html`<${Resumo} p=${p} recarregar=${recarregar} />`}
    ${atual === 'prazos' && html`<${PrazosDoProcesso} id=${id} mudou=${recarregar} />`}
    ${atual === 'fases' && html`<${FasesDoProcesso} id=${id} mudou=${recarregar} />`}
    ${atual === 'financeiro' && html`<${FinanceiroDoProcesso} id=${id} mudou=${recarregar} />`}
    ${atual === 'historico' && html`<${Historico} id=${id} anotacoes=${dados.anotacoes} historico=${dados.historico} recarregar=${recarregar} />`}
    ${EM_BREVE[atual] && html`<div class="cartao"><span class="etiqueta">${EM_BREVE[atual][0]}</span><p>${EM_BREVE[atual][1]}</p></div>`}
  </div>`;
}

function Resumo({ p, recarregar }) {
  const [erro, setErro] = useState('');
  const mudarStatus = async (e) => {
    setErro('');
    try { await api(`/api/processos/${p.id}/status`, { method: 'POST', body: { status: e.currentTarget.value } }); recarregar(); }
    catch (x) { setErro(x.message); }
  };
  const info = [
    ['Estado', `${NOME_UF[p.uf]} (${p.uf})`], ['Tribunal', p.tribunal], ['Comarca', p.comarca], ['Vara', p.vara],
    ['Tipo de perícia', p.tipo_pericia], ['Juiz', p.juiz],
    ['Data de nomeação', p.data_nomeacao && dataBR(p.data_nomeacao)], ['Data de aceitação', p.data_aceitacao && dataBR(p.data_aceitacao)],
  ];
  return html`<div>
    <${Erro} msg=${erro} />
    <div class="cartao">
      <div class="campo">
        <label for="st-rapido">Status</label>
        <select id="st-rapido" value=${p.status} onChange=${mudarStatus}>
          ${STATUS.map(([v, n]) => html`<option value=${v}>${n}</option>`)}
        </select>
      </div>
      ${info.map(([r, v]) => html`<div class="linha-info"><span>${r}</span><span>${v || '—'}</span></div>`)}
    </div>
    <div class="cartao">
      <h2>Partes</h2>
      ${p.partes.length === 0 && html`<p class="discreto">Nenhuma parte informada.</p>`}
      ${POLOS.map(([polo, nome]) => {
        const l = nomesPolo(p.partes, polo);
        return l.length ? html`<div class="linha-info"><span>${nome}${l.length > 1 ? 'es' : ''}</span><span>${l.join('; ')}</span></div>` : null;
      })}
    </div>
    <div class="cartao">
      <h2>Advogados e contatos</h2>
      ${p.advogados.length === 0 && html`<p class="discreto">Nenhum advogado informado.</p>`}
      ${p.advogados.map((a) => html`<div class="adv">
        <strong>${a.nome}</strong>${a.oab && html` <span class="discreto">· OAB ${a.oab}</span>`}${a.polo && html` <span class="discreto">· ${NOME_POLO[a.polo]}</span>`}
        <div class="contatos">
          ${a.email && html`<a href=${`mailto:${a.email}`}>${a.email}</a>`}
          ${a.telefone && html`<a href=${`tel:${soDigitos(a.telefone)}`}>${a.telefone}</a>`}
        </div>
      </div>`)}
    </div>
    <div class="acoes-form">
      <a class="botao" href=${`#/processos/${p.id}/editar`}>Editar processo</a>
    </div>
    <${Excluir} p=${p} />
  </div>`;
}

function Excluir({ p }) {
  const [aberto, setAberto] = useState(false);
  const [conf, setConf] = useState('');
  const [erro, setErro] = useState('');
  const [apagando, setApagando] = useState(false);
  const confere = soDigitos(conf) === p.numero_cnj;
  const apagar = async (e) => {
    e.preventDefault();
    setErro(''); setApagando(true);
    try {
      await api(`/api/processos/${p.id}`, { method: 'DELETE', body: { confirmacao: conf } });
      location.hash = '/processos';
    } catch (x) { setErro(x.message); setApagando(false); }
  };
  if (!aberto) {
    return html`<div class="zona-perigo"><button class="link-perigo" onClick=${() => setAberto(true)}>Excluir este processo…</button></div>`;
  }
  return html`<form class="cartao perigo" onSubmit=${apagar}>
    <h2>Excluir processo</h2>
    <p>Isto apaga o processo, as partes, os advogados, as anotações e o histórico. <strong>Não dá para desfazer.</strong></p>
    <${Erro} msg=${erro} />
    <div class="campo">
      <label for="conf">Para confirmar, digite o número do processo</label>
      <input id="conf" inputmode="numeric" autocomplete="off" value=${conf} placeholder=${formatarCNJ(p.numero_cnj)}
        onInput=${(e) => { const v = mascararCNJ(e.currentTarget.value); e.currentTarget.value = v; setConf(v); }} />
    </div>
    <div class="acoes-form">
      <button class="botao vermelho" type="submit" disabled=${!confere || apagando}>${apagando ? 'Excluindo…' : 'Excluir definitivamente'}</button>
      <button type="button" class="botao secundario" onClick=${() => { setAberto(false); setConf(''); setErro(''); }}>Cancelar</button>
    </div>
  </form>`;
}

function Historico({ id, anotacoes, historico, recarregar }) {
  const [texto, setTexto] = useState('');
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const anotar = async (e) => {
    e.preventDefault();
    if (!texto.trim()) return;
    setErro(''); setSalvando(true);
    try { await api(`/api/processos/${id}/anotacoes`, { method: 'POST', body: { texto } }); setTexto(''); recarregar(); }
    catch (x) { setErro(x.message); }
    setSalvando(false);
  };
  const apagarNota = async (n) => {
    if (!confirm('Apagar esta anotação? O histórico registra que ela foi apagada.')) return;
    try { await api(`/api/processos/${id}/anotacoes/${n.id}`, { method: 'DELETE' }); recarregar(); }
    catch (x) { setErro(x.message); }
  };
  const itens = [
    ...anotacoes.map((n) => ({ ...n, tipo: 'nota' })),
    ...historico.map((h) => ({ ...h, tipo: 'hist' })),
  ].sort((a, b) => b.criado_em.localeCompare(a.criado_em));
  return html`<div>
    <form class="cartao" onSubmit=${anotar}>
      <label for="nota">Nova anotação</label>
      <textarea id="nota" rows="3" maxlength="4000" value=${texto} onInput=${(e) => setTexto(e.currentTarget.value)}
        placeholder="Ex.: intimação recebida por e-mail; conversa com o cartório…"></textarea>
      <${Erro} msg=${erro} />
      <button class="botao pequeno mt" type="submit" disabled=${salvando || !texto.trim()}>${salvando ? 'Salvando…' : 'Salvar anotação'}</button>
    </form>
    <ol class="linha-tempo">
      ${itens.map((i) => html`<li class=${i.tipo}>
        <div class="quando">${quandoBR(i.criado_em)}</div>
        ${i.tipo === 'nota' ? html`<div class="nota-texto">${i.texto}</div>
            <button class="link-perigo pequeno" onClick=${() => apagarNota(i)}>Apagar anotação</button>`
          : i.acao === 'criado' ? html`<div>Processo cadastrado.</div>`
          : i.acao === 'conferido' ? html`<div>Dados conferidos com os autos.</div>`
          : i.detalhes?.texto ? html`<div>${i.detalhes.texto}</div>`
          : i.acao === 'anotacao_excluida' ? html`<div>Anotação apagada: <em>“${i.detalhes?.texto}”</em></div>`
          : html`<ul class="mudancas">${(i.detalhes || []).map((m) => html`<li><strong>${m.campo}:</strong> ${m.de} → ${m.para}</li>`)}</ul>`}
      </li>`)}
    </ol>
  </div>`;
}

// ---------- tipos de perícia (em Ajustes) ----------

export function TiposPericia() {
  const [{ dados, erro: erroCarga }, recarregar] = useCarregar('/api/tipos-pericia');
  const [novo, setNovo] = useState('');
  const [editando, setEditando] = useState(null);
  const [nome, setNome] = useState('');
  const [erro, setErro] = useState('');
  const agir = async (fn) => { setErro(''); try { await fn(); recarregar(); } catch (x) { setErro(x.message); } };
  return html`<div class="cartao">
    <h2>Tipos de perícia</h2>
    <p class="discreto">A lista que aparece no cadastro do processo.</p>
    <${Erro} msg=${erro || erroCarga} />
    ${dados?.tipos.map((t) => html`<div class="tipo-linha">
      ${editando === t.id
        ? html`<input value=${nome} onInput=${(e) => setNome(e.currentTarget.value)} maxlength="120" aria-label="Novo nome" />
            <button class="botao pequeno" onClick=${() => agir(async () => { await api(`/api/tipos-pericia/${t.id}`, { method: 'PUT', body: { nome } }); setEditando(null); })}>Salvar</button>
            <button class="botao secundario pequeno" onClick=${() => setEditando(null)}>Cancelar</button>`
        : html`<span class="tipo-nome">${t.nome}${t.em_uso > 0 && html` <span class="discreto">· ${t.em_uso} processo(s)</span>`}</span>
            <button class="link" onClick=${() => { setEditando(t.id); setNome(t.nome); }}>Renomear</button>
            ${t.em_uso === 0 && html`<button class="link-perigo" onClick=${() => confirm(`Apagar o tipo "${t.nome}"?`) && agir(() => api(`/api/tipos-pericia/${t.id}`, { method: 'DELETE' }))}>Apagar</button>`}`}
    </div>`)}
    <form class="repetida mt" onSubmit=${(e) => { e.preventDefault(); if (novo.trim()) agir(async () => { await api('/api/tipos-pericia', { method: 'POST', body: { nome: novo } }); setNovo(''); }); }}>
      <input value=${novo} onInput=${(e) => setNovo(e.currentTarget.value)} placeholder="Novo tipo de perícia" maxlength="120" aria-label="Novo tipo de perícia" />
      <button class="botao pequeno" type="submit" disabled=${!novo.trim()}>Adicionar</button>
    </form>
  </div>`;
}
