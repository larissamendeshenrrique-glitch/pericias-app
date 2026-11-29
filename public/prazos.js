// Perícias — telas de prazos (Etapa 3): prazos de cada processo, página geral com lista e calendário.
// A contagem usa as mesmas regras do servidor (comum.js), então a data mostrada é a que será gravada.
import { html, useState, useEffect, useMemo } from './vendor/preact-htm.js';
import { api } from './api.js';
import {
  TIPOS_PRAZO, NOME_TIPO_PRAZO, FORMAS_CONTAGEM, calcularVencimento, resumoPulados, situacaoPrazo,
  dataBR, dataBRSemana, hojeBR, motivoNaoConta, somarDias, formatarCNJ, FASE_DO_PRAZO,
} from './comum.js';

// ---------- peças comuns ----------

export const rotuloPrazo = (z) => (z.tipo === 'outro'
  ? (z.descricao || 'Outro prazo')
  : `${NOME_TIPO_PRAZO[z.tipo]}${z.descricao ? ` · ${z.descricao}` : ''}`);
export const SeloPrazo = ({ z }) => {
  const s = situacaoPrazo(z.vencimento, z.concluido_em);
  return html`<span class=${`selo s-${s.classe}`}>${s.texto}</span>`;
};
const comoConta = (z) => (z.forma === 'data_certa'
  ? 'Data certa'
  : `${z.dias} ${z.dias === 1 ? 'dia' : 'dias'} ${z.forma === 'uteis' ? (z.dias === 1 ? 'útil' : 'úteis') : (z.dias === 1 ? 'corrido' : 'corridos')} a partir da intimação em ${dataBR(z.data_inicio)}`);
const quandoBR = (iso) => new Date(iso).toLocaleString('pt-BR', {
  timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});
const Erro = ({ msg }) => (msg ? html`<div class="erro" role="alert">${msg}</div>` : null);
const ACAO = { criado: 'Cadastrado', alterado: 'Alterado', prorrogado: 'Prorrogado', concluido: 'Concluído', reaberto: 'Reaberto' };

// ---------- formulário (novo e editar) ----------

function FormPrazo({ processoId, prazo, salvo, cancelar }) {
  const ajustado = prazo && prazo.vencimento !== prazo.vencimento_calculado;
  const [f, setF] = useState(() => ({
    tipo: prazo?.tipo ?? 'aceite',
    descricao: prazo?.descricao ?? '',
    forma: prazo?.forma ?? 'uteis',
    data_inicio: prazo?.data_inicio ?? '',
    dias: prazo?.dias != null ? String(prazo.dias) : '',
    data_certa: prazo?.forma === 'data_certa' ? prazo.vencimento_calculado : '',
  }));
  // Ao editar um prazo que foi ajustado à mão ou prorrogado, a data atual é mantida (nunca some sem querer).
  const [ajustar, setAjustar] = useState(!!ajustado);
  const [ajuste, setAjuste] = useState({
    data: ajustado ? prazo.vencimento : '',
    motivo: ajustado ? (prazo.ajuste_motivo || 'Prorrogação (ver histórico do prazo)') : '',
  });
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const muda = (k) => (e) => setF({ ...f, [k]: e.currentTarget.value });
  const calc = calcularVencimento({ ...f, dias: f.dias === '' ? NaN : Number(f.dias) });
  const pulados = calc.pulados ? resumoPulados(calc.pulados) : [];
  const motivoAjuste = ajustar && ajuste.data ? motivoNaoConta(ajuste.data) : null;

  const enviar = async (e) => {
    e.preventDefault();
    setErro('');
    if (calc.erro) return setErro(calc.erro);
    if (ajustar && (!ajuste.data || !ajuste.motivo.trim())) return setErro('Para mudar a data à mão, informe a nova data e o motivo.');
    setSalvando(true);
    const corpo = { ...f, dias: f.dias === '' ? null : Number(f.dias), ajuste: ajustar ? ajuste : null };
    try {
      if (prazo) await api(`/api/prazos/${prazo.id}`, { method: 'PUT', body: corpo });
      else await api(`/api/processos/${processoId}/prazos`, { method: 'POST', body: corpo });
      salvo();
    } catch (x) { setErro(x.message); setSalvando(false); }
  };

  return html`<form class="cartao form-prazo" onSubmit=${enviar} novalidate>
    <h2>${prazo ? 'Editar prazo' : 'Novo prazo'}</h2>
    <${Erro} msg=${erro} />
    <div class="grade">
      <div class="campo">
        <label for="pz-tipo">Tipo</label>
        <select id="pz-tipo" value=${f.tipo} onChange=${muda('tipo')}>
          ${TIPOS_PRAZO.map(([v, n]) => html`<option value=${v}>${n}</option>`)}
        </select>
      </div>
      <div class="campo">
        <label for="pz-desc">${f.tipo === 'outro' ? 'Descrição' : 'Observação (opcional)'}</label>
        <input id="pz-desc" value=${f.descricao} onInput=${muda('descricao')} maxlength="200"
          placeholder=${f.tipo === 'outro' ? 'Ex.: manifestação sobre documentos' : ''} />
      </div>
    </div>
    <div class="campo">
      <span class="rotulo">Como o prazo é contado</span>
      <div class="segmentos" role="radiogroup" aria-label="Como o prazo é contado">
        ${FORMAS_CONTAGEM.map(([v, n]) => html`<button type="button" role="radio" aria-checked=${f.forma === v}
          class=${f.forma === v ? 'ativo' : ''} onClick=${() => setF({ ...f, forma: v })}>${n}</button>`)}
      </div>
    </div>
    ${f.forma === 'data_certa'
      ? html`<div class="campo">
          <label for="pz-dc">Data do vencimento</label>
          <input id="pz-dc" type="date" value=${f.data_certa} onInput=${muda('data_certa')} />
        </div>`
      : html`<div class="grade">
          <div class="campo">
            <label for="pz-ini">Data da intimação (ciência)</label>
            <input id="pz-ini" type="date" value=${f.data_inicio} onInput=${muda('data_inicio')} />
            <p class="dica">Publicação no DJe: use a data da publicação (o dia útil seguinte ao da disponibilização).</p>
          </div>
          <div class="campo">
            <label for="pz-dias">Quantidade de dias</label>
            <input id="pz-dias" type="number" inputmode="numeric" min="1" max="365" value=${f.dias} onInput=${muda('dias')} />
          </div>
        </div>`}

    ${!calc.erro && html`<div class="conta">
      <div class="conta-venc">Vence em <strong>${dataBRSemana(calc.vencimento)}</strong>${ajustar && ajuste.data && ajuste.data !== calc.vencimento ? html` <span class="discreto">(pela contagem)</span>` : ''}</div>
      ${f.forma !== 'data_certa' && html`<ul class="conta-memoria">
        <li>Primeiro dia contado: ${dataBRSemana(calc.primeiro)}</li>
        ${pulados.length ? html`<li>Não contados: ${pulados.join('; ')}</li>` : f.forma === 'uteis' && html`<li>Nenhum dia pulado.</li>`}
      </ul>`}
      ${calc.alertas.map((a) => html`<p class="alerta-conta">${a}</p>`)}
    </div>`}

    <label class="marcar">
      <input type="checkbox" checked=${ajustar} onChange=${(e) => setAjustar(e.currentTarget.checked)} />
      Mudar a data à mão (feriado local, recesso, portaria de suspensão)
    </label>
    ${ajustar && html`<div class="grade ajuste">
      <div class="campo">
        <label for="pz-aj">Data que vale</label>
        <input id="pz-aj" type="date" value=${ajuste.data} onInput=${(e) => setAjuste({ ...ajuste, data: e.currentTarget.value })} />
        ${motivoAjuste && html`<p class="dica erro-texto">Atenção: essa data é ${motivoAjuste}.</p>`}
      </div>
      <div class="campo">
        <label for="pz-mot">Motivo</label>
        <input id="pz-mot" value=${ajuste.motivo} maxlength="200" placeholder="Ex.: feriado municipal em 08/12"
          onInput=${(e) => setAjuste({ ...ajuste, motivo: e.currentTarget.value })} />
      </div>
    </div>`}

    <div class="acoes-form">
      <button class="botao" type="submit" disabled=${salvando}>${salvando ? 'Salvando…' : prazo ? 'Salvar prazo' : 'Cadastrar prazo'}</button>
      <button type="button" class="botao secundario" onClick=${cancelar}>Cancelar</button>
    </div>
  </form>`;
}

// ---------- um prazo ----------

function CartaoPrazo({ z, eventos, recarregar, editar }) {
  const [prorrogando, setProrrogando] = useState(false);
  const [pr, setPr] = useState({ modo: 'dias', dias: '', nova_data: '', motivo: '' });
  const [erro, setErro] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const agir = async (fn) => {
    setErro(''); setOcupado(true);
    try { await fn(); recarregar(); } catch (x) { setErro(x.message); }
    setOcupado(false);
  };
  const meus = eventos.filter((e) => e.prazo_id === z.id);
  const prorrogar = (e) => {
    e.preventDefault();
    agir(async () => {
      await api(`/api/prazos/${z.id}/prorrogar`, { method: 'POST', body: { ...pr, dias: Number(pr.dias) } });
      setProrrogando(false); setPr({ modo: 'dias', dias: '', nova_data: '', motivo: '' });
    });
  };
  return html`<div class=${`cartao prazo ${z.concluido_em ? 'feito' : ''}`}>
    <div class="prazo-topo">
      <strong>${rotuloPrazo(z)}</strong>
      <${SeloPrazo} z=${z} />
    </div>
    <div class="prazo-venc">Vence ${dataBRSemana(z.vencimento)}</div>
    <div class="discreto">${comoConta(z)}</div>
    ${z.vencimento !== z.vencimento_calculado && html`<div class="discreto">
      A contagem dava ${dataBR(z.vencimento_calculado)}. ${z.ajuste_motivo ? `Ajustado à mão: ${z.ajuste_motivo}.` : 'Prorrogado (veja o histórico abaixo).'}
    </div>`}
    ${z.concluido_em && html`<div class="discreto">Concluído em ${quandoBR(z.concluido_em)}.</div>`}
    <${Erro} msg=${erro} />
    <div class="acoes-prazo">
      ${z.concluido_em
        ? html`<button class="botao secundario pequeno" disabled=${ocupado}
            onClick=${() => agir(() => api(`/api/prazos/${z.id}/reabrir`, { method: 'POST' }))}>Reabrir</button>`
        : html`<button class="botao pequeno" disabled=${ocupado}
              onClick=${() => agir(async () => {
                await api(`/api/prazos/${z.id}/concluir`, { method: 'POST' });
                // prazo ligado a uma fase: pergunta se marca a fase como feita (nunca marca sozinho)
                const fase = FASE_DO_PRAZO[z.tipo];
                if (!fase) return;
                const { fases } = await api(`/api/processos/${z.processo_id}/fases`);
                const atual = fases.find((f) => f.fase === fase.id);
                if (atual && atual.situacao !== 'feita' && confirm(`Marcar também a fase "${fase.nome}" como feita, com a data de hoje?`)) {
                  await api(`/api/processos/${z.processo_id}/fases/${fase.id}`, { method: 'PUT', body: { situacao: 'feita', data: hojeBR(), observacao: atual.observacao } });
                }
              })}>✓ Concluir</button>
            <button class="botao secundario pequeno" onClick=${() => setProrrogando(!prorrogando)}>Prorrogar</button>
            <button class="botao secundario pequeno" onClick=${() => editar(z)}>Editar</button>`}
      <button class="link-perigo" onClick=${() => confirm(`Excluir o prazo "${rotuloPrazo(z)}"? Use isto só para prazo cadastrado por engano; para prazo cumprido, use Concluir.`)
        && agir(() => api(`/api/prazos/${z.id}`, { method: 'DELETE' }))}>Excluir</button>
    </div>
    ${prorrogando && html`<form class="prorrogar" onSubmit=${prorrogar} novalidate>
      <div class="segmentos" role="radiogroup" aria-label="Como prorrogar">
        <button type="button" role="radio" aria-checked=${pr.modo === 'dias'} class=${pr.modo === 'dias' ? 'ativo' : ''}
          onClick=${() => setPr({ ...pr, modo: 'dias' })}>Dias úteis a mais</button>
        <button type="button" role="radio" aria-checked=${pr.modo === 'data'} class=${pr.modo === 'data' ? 'ativo' : ''}
          onClick=${() => setPr({ ...pr, modo: 'data' })}>Nova data</button>
      </div>
      <div class="grade mt">
        ${pr.modo === 'dias'
          ? html`<input type="number" inputmode="numeric" min="1" max="365" placeholder="Quantos dias úteis" value=${pr.dias}
              onInput=${(e) => setPr({ ...pr, dias: e.currentTarget.value })} aria-label="Dias úteis a mais" />`
          : html`<input type="date" value=${pr.nova_data} onInput=${(e) => setPr({ ...pr, nova_data: e.currentTarget.value })} aria-label="Nova data" />`}
        <input placeholder="Motivo (ex.: deferido pelo juízo, ID 123)" maxlength="200" value=${pr.motivo}
          onInput=${(e) => setPr({ ...pr, motivo: e.currentTarget.value })} aria-label="Motivo da prorrogação" />
      </div>
      <p class="dica">Dias úteis a mais são contados a partir do vencimento atual (${dataBR(z.vencimento)}).</p>
      <button class="botao pequeno" type="submit" disabled=${ocupado}>Salvar prorrogação</button>
    </form>`}
    ${meus.length > 0 && html`<details class="hist-prazo">
      <summary>Histórico deste prazo (${meus.length})</summary>
      <ul>${meus.map((e) => html`<li>
        <span class="quando">${quandoBR(e.criado_em)}</span> ${ACAO[e.acao]}
        ${e.de && e.para && e.de !== e.para ? html`: ${dataBR(e.de)} → ${dataBR(e.para)}` : e.acao === 'criado' && e.para ? html`: vence ${dataBR(e.para)}` : ''}
        ${e.motivo && html` <span class="discreto">(${e.motivo})</span>`}
      </li>`)}</ul>
    </details>`}
  </div>`;
}

// ---------- aba Prazos do processo ----------

export function PrazosDoProcesso({ id, mudou }) {
  const [dados, setDados] = useState(null);
  const [erro, setErro] = useState('');
  const [modo, setModo] = useState(null); // null | 'novo' | objeto do prazo em edição
  const carregar = () => api(`/api/processos/${id}/prazos`).then(setDados).catch((x) => setErro(x.message));
  // depois de qualquer mudança, atualiza também o cabeçalho e o histórico do processo
  const recarregar = () => { carregar(); mudou?.(); };
  useEffect(() => { carregar(); }, [id]);
  if (erro) return html`<${Erro} msg=${erro} />`;
  if (!dados) return html`<p class="carregando">Carregando…</p>`;
  const abertos = dados.prazos.filter((z) => !z.concluido_em);
  const feitos = dados.prazos.filter((z) => z.concluido_em);
  const pronto = () => { setModo(null); recarregar(); };
  return html`<div>
    <div class="barra-titulo">
      <p class="discreto sem-margem">Data de nomeação: <strong>${dados.data_nomeacao ? dataBR(dados.data_nomeacao) : 'não informada'}</strong>
        ${!dados.data_nomeacao && html` · <a href=${`#/processos/${id}/editar`}>informar</a>`}</p>
      ${!modo && html`<button class="botao pequeno" onClick=${() => setModo('novo')}>+ Novo prazo</button>`}
    </div>
    ${modo && html`<${FormPrazo} key=${modo === 'novo' ? 'novo' : modo.id} processoId=${id} prazo=${modo === 'novo' ? null : modo}
      salvo=${pronto} cancelar=${() => setModo(null)} />`}
    ${!modo && abertos.length === 0 && html`<div class="cartao vazio"><p class="discreto">Nenhum prazo em aberto neste processo.</p></div>`}
    ${!modo && abertos.map((z) => html`<${CartaoPrazo} key=${z.id} z=${z} eventos=${dados.eventos} recarregar=${recarregar} editar=${setModo} />`)}
    ${!modo && feitos.length > 0 && html`<details class="concluidos">
      <summary>Concluídos (${feitos.length})</summary>
      ${feitos.map((z) => html`<${CartaoPrazo} key=${z.id} z=${z} eventos=${dados.eventos} recarregar=${recarregar} editar=${setModo} />`)}
    </details>`}
  </div>`;
}

// ---------- página Prazos (todos os processos) ----------

const GRUPOS = [
  ['vencido', 'Vencidos', (n) => n < 0],
  ['hoje', 'Hoje', (n) => n === 0],
  ['amanha', 'Amanhã', (n) => n === 1],
  ['semana', 'Próximos 7 dias', (n) => n >= 2 && n <= 7],
  ['depois', 'Mais adiante', (n) => n > 7],
];

export function ItemPrazo({ z }) {
  return html`<a class="item-prazo" href=${`#/processos/${z.processo_id}/prazos`}>
    <div class="prazo-topo"><strong>${rotuloPrazo(z)}</strong><${SeloPrazo} z=${z} /></div>
    <div class="prazo-venc">${z.concluido_em ? `Venceu ${dataBRSemana(z.vencimento)}` : `Vence ${dataBRSemana(z.vencimento)}`}</div>
    <div class="proc-num pequeno">${formatarCNJ(z.numero_cnj)}</div>
    <div class="discreto">${[z.autor && z.reu ? `${z.autor} × ${z.reu}` : z.autor || z.reu, z.comarca || z.tribunal].filter(Boolean).join(' · ')}</div>
  </a>`;
}

export function PaginaPrazos() {
  const [visao, setVisao] = useState('lista');
  const [situacao, setSituacao] = useState('abertos');
  const [dados, setDados] = useState(null);
  const [erro, setErro] = useState('');
  useEffect(() => {
    setDados(null);
    api(`/api/prazos?situacao=${visao === 'calendario' ? 'abertos' : situacao}`).then((d) => setDados(d.prazos)).catch((x) => setErro(x.message));
  }, [situacao, visao]);
  const hoje = hojeBR();

  return html`<div>
    <div class="barra-titulo"><h1>Prazos</h1></div>
    <div class="segmentos largos" role="tablist" aria-label="Forma de ver">
      <button role="tab" aria-selected=${visao === 'lista'} class=${visao === 'lista' ? 'ativo' : ''} onClick=${() => setVisao('lista')}>Lista</button>
      <button role="tab" aria-selected=${visao === 'calendario'} class=${visao === 'calendario' ? 'ativo' : ''} onClick=${() => setVisao('calendario')}>Calendário</button>
    </div>
    <${Erro} msg=${erro} />
    ${visao === 'lista' && html`<div class="filtros-prazo">
      <select value=${situacao} onChange=${(e) => setSituacao(e.currentTarget.value)} aria-label="Quais prazos mostrar">
        <option value="abertos">Prazos em aberto</option>
        <option value="concluidos">Prazos concluídos</option>
      </select>
    </div>`}
    ${!dados && !erro && html`<p class="carregando">Carregando…</p>`}
    ${dados && visao === 'lista' && html`<${ListaGeral} prazos=${dados} situacao=${situacao} hoje=${hoje} />`}
    ${dados && visao === 'calendario' && html`<${Calendario} prazos=${dados} hoje=${hoje} />`}
  </div>`;
}

function ListaGeral({ prazos, situacao, hoje }) {
  if (!prazos.length) {
    return html`<div class="cartao vazio"><p class="discreto">${situacao === 'abertos'
      ? 'Nenhum prazo em aberto. Os prazos são cadastrados dentro de cada processo, na aba Prazos.'
      : 'Nenhum prazo concluído ainda.'}</p></div>`;
  }
  if (situacao === 'concluidos') return html`<div>${prazos.map((z) => html`<${ItemPrazo} key=${z.id} z=${z} />`)}</div>`;
  return html`<div>${GRUPOS.map(([chave, titulo, regra]) => {
    const l = prazos.filter((z) => regra(situacaoPrazo(z.vencimento, null, hoje).n));
    return l.length ? html`<section class=${`grupo-prazo g-${chave}`}>
      <h2>${titulo} <span class="discreto">· ${l.length}</span></h2>
      ${l.map((z) => html`<${ItemPrazo} key=${z.id} z=${z} />`)}
    </section>` : null;
  })}</div>`;
}

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const ORDEM = ['vencido', 'hoje', 'amanha', 'ate3', 'ate7', 'longe'];

function Calendario({ prazos, hoje }) {
  const [mes, setMes] = useState(hoje.slice(0, 7));
  const [dia, setDia] = useState(hoje);
  const porDia = useMemo(() => {
    const m = {};
    for (const z of prazos) (m[z.vencimento] ??= []).push(z);
    return m;
  }, [prazos]);
  const [ano, mm] = mes.split('-').map(Number);
  const primeiro = `${mes}-01`;
  const inicioSemana = new Date(Date.UTC(ano, mm - 1, 1)).getUTCDay();
  const diasNoMes = new Date(Date.UTC(ano, mm, 0)).getUTCDate();
  const celulas = [...Array(inicioSemana).fill(null), ...Array.from({ length: diasNoMes }, (_, i) => somarDias(primeiro, i))];
  const mudarMes = (n) => {
    const d = new Date(Date.UTC(ano, mm - 1 + n, 1));
    setMes(d.toISOString().slice(0, 7));
  };
  const doDia = porDia[dia] || [];
  return html`<div>
    <div class="cal-cabeca">
      <button class="botao secundario pequeno" onClick=${() => mudarMes(-1)} aria-label="Mês anterior">‹</button>
      <strong>${MESES[mm - 1]} de ${ano}</strong>
      <button class="botao secundario pequeno" onClick=${() => mudarMes(1)} aria-label="Próximo mês">›</button>
    </div>
    <div class="cal-grade" role="grid">
      ${['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((d) => html`<div class="cal-sem">${d}</div>`)}
      ${celulas.map((d) => {
        if (!d) return html`<div class="cal-vazio"></div>`;
        const l = porDia[d] || [];
        const pior = l.map((z) => situacaoPrazo(z.vencimento, null, hoje).classe).sort((a, b) => ORDEM.indexOf(a) - ORDEM.indexOf(b))[0];
        const cls = ['cal-dia', motivoNaoConta(d) ? 'nao-util' : '', d === hoje ? 'hoje' : '', d === dia ? 'escolhido' : ''].join(' ');
        return html`<button class=${cls} onClick=${() => setDia(d)} aria-label=${`${dataBR(d)}${l.length ? `, ${l.length} prazo(s)` : ''}`}>
          <span>${Number(d.slice(8))}</span>
          ${l.length > 0 && html`<span class=${`cal-ponto s-${pior}`}>${l.length}</span>`}
        </button>`;
      })}
    </div>
    <p class="discreto legenda">Dias em cinza: fins de semana, feriados nacionais e a suspensão de 20/12 a 20/01.</p>
    <h2 class="mt">${dataBRSemana(dia)}${motivoNaoConta(dia) ? html` <span class="discreto">· ${motivoNaoConta(dia)}</span>` : ''}</h2>
    ${doDia.length ? doDia.map((z) => html`<${ItemPrazo} key=${z.id} z=${z} />`) : html`<p class="discreto">Nenhum prazo vence neste dia.</p>`}
  </div>`;
}
