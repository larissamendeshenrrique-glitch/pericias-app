// Perícias — fases da perícia (Etapa 5): checklist das fases com barra de progresso.
// Fase ligada a um tipo de prazo: ao marcar como feita, o app PERGUNTA se quer concluir o prazo (nunca conclui sozinho).
import { html, useState, useEffect } from './vendor/preact-htm.js';
import { api } from './api.js';
import { FASES, FASE_POR_ID, NOME_TIPO_PRAZO, progressoFases, dataBR, hojeBR } from './comum.js';

const rotuloPrazo = (z) => (z.tipo === 'outro' ? (z.descricao || 'Outro prazo') : `${NOME_TIPO_PRAZO[z.tipo]}${z.descricao ? ` · ${z.descricao}` : ''}`);

const ligada = (def) => {
  const nomes = (def.prazos || []).map((t) => NOME_TIPO_PRAZO[t].toLowerCase());
  if (!nomes.length) return '';
  return ` · ligada ${nomes.length > 1 ? 'aos prazos' : 'ao prazo'} de ${nomes.join(' e ')}`;
};

export function BarraProgresso({ p, compacta }) {
  if (!p) return null;
  return html`<div class=${`progresso ${compacta ? 'compacta' : ''}`} aria-label=${`Fases: ${p.feitas} de ${p.aplicaveis} feitas`}>
    <div class="progresso-texto"><span>Fases: <strong>${p.feitas} de ${p.aplicaveis}</strong></span><span>${p.pct}%</span></div>
    <div class="progresso-trilho"><div class="progresso-barra" style=${`width:${p.pct}%`}></div></div>
  </div>`;
}

export function FasesDoProcesso({ id, mudou }) {
  const [dados, setDados] = useState(null);
  const [erro, setErro] = useState('');
  const [aberta, setAberta] = useState(null);
  const [ocupada, setOcupada] = useState(null);
  const carregar = () => api(`/api/processos/${id}/fases`).then(setDados).catch((x) => setErro(x.message));
  useEffect(() => { carregar(); }, [id]);
  if (erro && !dados) return html`<div class="erro" role="alert">${erro}</div>`;
  if (!dados) return html`<p class="carregando">Carregando…</p>`;

  // Grava a fase e, se ela foi marcada como feita e tem prazo ligado em aberto, pergunta se conclui o prazo.
  const salvar = async (fase, corpo) => {
    setErro(''); setOcupada(fase);
    try {
      await api(`/api/processos/${id}/fases/${fase}`, { method: 'PUT', body: corpo });
      const tipos = FASE_POR_ID[fase].prazos || [];
      if (corpo.situacao === 'feita' && tipos.length) {
        for (const z of dados.prazos_abertos.filter((x) => tipos.includes(x.tipo))) {
          if (confirm(`Concluir também o prazo "${rotuloPrazo(z)}", que vence em ${dataBR(z.vencimento)}?`)) {
            await api(`/api/prazos/${z.id}/concluir`, { method: 'POST' });
          }
        }
      }
      await carregar();
      setAberta(null);
      mudou?.();
    } catch (x) { setErro(x.message); }
    setOcupada(null);
  };
  const tocarMarca = (f) => {
    if (f.situacao === 'pendente') return salvar(f.fase, { situacao: 'feita', data: hojeBR(), observacao: f.observacao });
    if (f.situacao === 'feita' && confirm(`Desmarcar a fase ${FASE_POR_ID[f.fase].nome}? Ela volta para pendente.`)) {
      return salvar(f.fase, { situacao: 'pendente', observacao: f.observacao });
    }
    if (f.situacao === 'nao_se_aplica') setAberta(f.fase);
  };

  const p = progressoFases(dados.fases);
  const naoSeAplica = dados.fases.length - p.aplicaveis;
  return html`<div>
    <div class="cartao">
      <${BarraProgresso} p=${p} />
      <p class="discreto sem-margem">${p.feitas === p.aplicaveis && p.aplicaveis > 0 ? 'Todas as fases que se aplicam estão feitas.'
        : `Toque no círculo para marcar a fase como feita (com a data de hoje). Toque no nome para mudar a data, anotar ou marcar "não se aplica".`}
        ${naoSeAplica ? ` ${naoSeAplica} fase(s) marcada(s) como não se aplica.` : ''}</p>
    </div>
    ${erro && html`<div class="erro" role="alert">${erro}</div>`}
    <ol class="fases">
      ${dados.fases.map((f, i) => {
        const def = FASE_POR_ID[f.fase];
        return html`<li class=${`fase f-${f.situacao}`} key=${f.fase}>
          <div class="fase-linha">
            <button class="fase-marca" onClick=${() => tocarMarca(f)} disabled=${ocupada === f.fase}
              aria-label=${f.situacao === 'feita' ? `Desmarcar ${def.nome}` : `Marcar ${def.nome} como feita`}>
              ${f.situacao === 'feita' ? '✓' : f.situacao === 'nao_se_aplica' ? '–' : i + 1}
            </button>
            <button class="fase-nome" onClick=${() => setAberta(aberta === f.fase ? null : f.fase)} aria-expanded=${aberta === f.fase}>
              <strong>${def.nome}</strong>
              <span class="discreto">${def.controle}</span>
              <span class="fase-situacao">${f.situacao === 'feita' ? (f.data ? `Feita em ${dataBR(f.data)}` : 'Feita (sem data; toque para informar)')
                : f.situacao === 'nao_se_aplica' ? 'Não se aplica' : 'Pendente'}${ligada(def)}</span>
              ${f.observacao && html`<span class="fase-obs">${f.observacao}</span>`}
            </button>
          </div>
          ${aberta === f.fase && html`<${EditarFase} f=${f} salvar=${salvar} ocupada=${ocupada === f.fase} fechar=${() => setAberta(null)} />`}
        </li>`;
      })}
    </ol>
  </div>`;
}

function EditarFase({ f, salvar, ocupada, fechar }) {
  const [data, setData] = useState(f.data || hojeBR());
  const [obs, setObs] = useState(f.observacao || '');
  return html`<div class="fase-editar">
    <div class="grade">
      <div class="campo">
        <label for=${`fd-${f.fase}`}>Feita em</label>
        <input id=${`fd-${f.fase}`} type="date" max=${hojeBR()} value=${data} onInput=${(e) => setData(e.currentTarget.value)} />
      </div>
      <div class="campo">
        <label for=${`fo-${f.fase}`}>Observação (opcional)</label>
        <input id=${`fo-${f.fase}`} maxlength="500" value=${obs} onInput=${(e) => setObs(e.currentTarget.value)}
          placeholder="Ex.: manifestação protocolada, ID 123" />
      </div>
    </div>
    <div class="acoes-form">
      <button class="botao pequeno" disabled=${ocupada} onClick=${() => salvar(f.fase, { situacao: 'feita', data, observacao: obs })}>
        ${f.situacao === 'feita' ? 'Salvar' : 'Marcar como feita'}</button>
      ${f.situacao !== 'nao_se_aplica' && html`<button class="botao secundario pequeno" disabled=${ocupada}
        onClick=${() => salvar(f.fase, { situacao: 'nao_se_aplica', observacao: obs })}>Não se aplica</button>`}
      ${f.situacao !== 'pendente' && html`<button class="botao secundario pequeno" disabled=${ocupada}
        onClick=${() => salvar(f.fase, { situacao: 'pendente', observacao: obs })}>Voltar para pendente</button>`}
      ${f.situacao === 'pendente' && obs !== (f.observacao || '') && html`<button class="botao secundario pequeno" disabled=${ocupada}
        onClick=${() => salvar(f.fase, { situacao: 'pendente', observacao: obs })}>Salvar só a observação</button>`}
      <button class="link" onClick=${fechar}>Fechar</button>
    </div>
  </div>`;
}
