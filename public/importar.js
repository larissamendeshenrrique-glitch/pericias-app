// Perícias — importar da análise (Etapa 8, plano B): a Larissa cola o código que o Claude gerou.
// O caminho principal é o Claude gravar direto (com o "sim" dela); os dois passam pelas mesmas regras do servidor.
import { html, useState, useEffect } from './vendor/preact-htm.js';
import { api } from './api.js';
import { formatarCNJ } from './comum.js';

const quandoBR = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', {
  timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
}) : '—');

function previa(codigo) {
  try {
    const d = JSON.parse(codigo);
    if (d?.versao !== 1 || !d.processo) return { erro: 'Código não reconhecido. Copie de novo o código inteiro que o Claude gerou.' };
    return { ok: d };
  } catch { return codigo.trim() ? { erro: 'O código está incompleto. Copie de novo o código inteiro, do primeiro ao último caractere.' } : {}; }
}

export function PaginaImportar() {
  const [codigo, setCodigo] = useState('');
  const [lista, setLista] = useState(null);
  const [m, setM] = useState({});
  const carregar = () => api('/api/importacoes').then((d) => setLista(d.importacoes)).catch(() => {});
  useEffect(() => { carregar(); }, []);
  const p = previa(codigo);
  const importar = async () => {
    setM({ ocupado: true });
    try {
      const r = await api('/api/importacoes', { method: 'POST', body: { codigo } });
      setM({ ok: r.processo_id });
      setCodigo('');
    } catch (x) { setM({ erro: x.message }); }
    carregar();
  };
  const descartar = async (id) => { await api(`/api/importacoes/${id}/descartar`, { method: 'POST' }).catch(() => {}); carregar(); };
  const pr = p.ok?.processo;
  return html`<div>
    <a class="voltar" href="#/processos">‹ Processos</a>
    <h1>Importar da análise</h1>
    <div class="cartao">
      <p>Normalmente o Claude sobe o processo sozinho, depois de perguntar se você quer. Esta tela é o plano B:
        quando ele não conseguir, ele te entrega um código; cole aqui.</p>
      <p class="discreto">O processo entra com o selo "Veio da análise — conferir". Confira os dados com os autos e toque em Conferido.</p>
      ${m.erro && html`<div class="erro" role="alert">${m.erro}</div>`}
      ${m.ok && html`<div class="ok">Processo importado. <a href=${`#/processos/${m.ok}`}>Abrir para conferir ›</a></div>`}
      <label for="codigo">Código de importação</label>
      <textarea id="codigo" rows="6" spellcheck="false" autocapitalize="none" value=${codigo}
        onInput=${(e) => { setCodigo(e.currentTarget.value); setM({}); }} placeholder='{"versao":1,"processo":{…}}'></textarea>
      ${p.erro && html`<p class="dica erro-texto">${p.erro}</p>`}
      ${pr && html`<div class="conta mt">
        <div><strong>${formatarCNJ(String(pr.numero_cnj || ''))}</strong></div>
        <div class="discreto">${[pr.comarca, pr.vara].filter(Boolean).join(' · ')}</div>
        <div class="discreto">${(pr.partes || []).map((x) => x.nome).join(' × ')}</div>
        <div class="discreto">${(p.ok.prazos || []).length} prazo(s)</div>
      </div>`}
      <button class="botao mt" onClick=${importar} disabled=${!pr || m.ocupado}>${m.ocupado ? 'Importando…' : 'Importar'}</button>
    </div>
    ${lista && lista.length > 0 && html`<div class="cartao">
      <h2>Últimas importações</h2>
      ${lista.map((i) => html`<div class="imp-item">
        <div class="imp-topo">
          <span class="discreto">${quandoBR(i.criado_em)} · ${i.origem === 'claude' ? 'pelo Claude' : 'código colado'}</span>
          ${i.situacao === 'importado' ? html`<span class="selo s-concluido">importado</span>`
            : i.situacao === 'pendente' ? html`<span class="selo">aguardando</span>`
            : html`<span class="selo s-vencido">não entrou</span>`}
        </div>
        ${i.situacao === 'importado' && (i.processo_id
          ? html`<a class="proc-num" href=${`#/processos/${i.processo_id}`}>${formatarCNJ(i.numero_cnj || '')}</a>`
          : html`<div class="discreto">Processo excluído depois.</div>`)}
        ${i.situacao === 'erro' && html`<div class="imp-erro">${i.erro}</div>
          <div class="imp-acoes"><span class="discreto">Peça ao Claude para corrigir e subir de novo.</span>
            <button class="link" onClick=${() => descartar(i.id)}>Descartar</button></div>`}
      </div>`)}
    </div>`}
  </div>`;
}
