// Perícias — Painel (Etapa 7): a tela inicial com a visão geral da atividade.
import { html, useState, useEffect } from './vendor/preact-htm.js';
import { api } from './api.js';
import { NOME_STATUS, STATUS, NOME_UF, reais, formatarCNJ } from './comum.js';
import { ItemPrazo } from './prazos.js';
import { BarraProgresso } from './fases.js';
import { avisosLigadosAqui } from './avisos.js';

const COR_STATUS = {
  aguardando_aceite: 'amarelo', aguardando_honorarios: 'amarelo', resposta_impugnacao: 'laranja', em_andamento: 'marca',
  aguardando_documentos: 'amarelo', laudo_entregue: 'marca', em_esclarecimentos: 'laranja', concluido: 'verde', encerrado_sem_laudo: 'cinza',
};

export function PaginaPainel({ usuario }) {
  const [d, setD] = useState(null);
  const [erro, setErro] = useState('');
  const [avisos, setAvisos] = useState(null);
  useEffect(() => {
    api('/api/painel').then(setD).catch((x) => setErro(x.message));
    avisosLigadosAqui().then(setAvisos).catch(() => setAvisos(null));
  }, []);
  const nome = (usuario?.nome || '').split(' ')[0];
  const hojeTexto = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  return html`<div>
    <h1>Olá${nome ? `, ${nome}` : ''}</h1>
    <p class="discreto">${hojeTexto}</p>
    ${erro && html`<div class="erro" role="alert">${erro}</div>`}
    ${avisos === false && html`<a class="faixa" href="#/ajustes">Os avisos de prazo estão desligados neste aparelho. <strong>Ligar em Ajustes ›</strong></a>`}
    ${!d && !erro && html`<p class="carregando">Carregando…</p>`}
    ${d && d.total_processos === 0 && html`<div class="cartao vazio">
      <p><strong>Nenhum processo cadastrado ainda.</strong></p>
      <p class="discreto">Cadastre o primeiro processo, ou peça ao Claude para subir os dados quando ele analisar um processo.</p>
      <a class="botao" href="#/processos/novo">+ Novo processo</a>
    </div>`}
    ${d && d.total_processos > 0 && html`<div>
      ${d.para_conferir.length > 0 && html`<div class="faixa amarela">
        <strong>${d.para_conferir.length === 1 ? '1 processo veio da análise e precisa ser conferido:'
          : `${d.para_conferir.length} processos vieram da análise e precisam ser conferidos:`}</strong>
        ${d.para_conferir.map((p) => html` <a href=${`#/processos/${p.id}`}>${formatarCNJ(p.numero_cnj)}</a>`)}
      </div>`}
      ${d.importacoes_com_erro.length > 0 && html`<a class="faixa vermelha" href="#/processos/importar">
        ${d.importacoes_com_erro.length === 1 ? 'Um cadastro feito pelo Claude não entrou' : `${d.importacoes_com_erro.length} cadastros feitos pelo Claude não entraram`}: ${d.importacoes_com_erro[0].erro} <strong>Ver ›</strong></a>`}

      <div class="cartoes-num painel">
        <a class="cartao" href="#/processos"><span>Processos ativos</span><strong>${d.ativos}</strong></a>
        <a class=${`cartao ${d.prazos_vencidos ? 'alerta' : d.prazos_proximos ? 'atencao' : ''}`} href="#/prazos">
          <span>Prazos próximos (7 dias)</span><strong>${d.prazos_proximos}</strong>
          ${d.prazos_vencidos > 0 && html`<em>${d.prazos_vencidos} ${d.prazos_vencidos === 1 ? 'vencido' : 'vencidos'}</em>`}</a>
        <a class="cartao" href="#/financeiro"><span>Honorários pendentes</span><strong>${reais(d.honorarios_pendentes)}</strong></a>
        <a class="cartao" href="#/financeiro"><span>Receita recebida no mês</span><strong>${reais(d.receita_mes)}</strong><small>valor bruto</small></a>
      </div>

      <div class="cartao">
        <div class="barra-titulo"><h2 class="sem-margem">Próximos prazos</h2><a href="#/prazos">Ver todos ›</a></div>
        ${d.proximos_prazos.length === 0 ? html`<p class="discreto">Nenhum prazo em aberto.</p>`
          : d.proximos_prazos.map((z) => html`<${ItemPrazo} key=${z.id} z=${z} />`)}
      </div>

      <div class="grade">
        <div class="cartao">
          <h2>Distribuição dos processos</h2>
          ${STATUS.filter(([s]) => d.por_status.some((x) => x.status === s)).map(([s, nomeS]) => {
            const n = d.por_status.find((x) => x.status === s).n;
            return html`<div class="dist">
              <div class="dist-topo"><span>${nomeS}</span><strong>${n}</strong></div>
              <span class="barra-fundo"><span class=${`barra-cheia cor-${COR_STATUS[s]}`} style=${`width:${Math.max(3, (n / d.total_processos) * 100)}%`}></span></span>
            </div>`;
          })}
        </div>
        <div class="cartao">
          <h2>Processos ativos por estado</h2>
          ${d.por_uf.length === 0 ? html`<p class="discreto">Nenhum processo ativo.</p>` : d.por_uf.map((x) => html`<div class="dist">
            <div class="dist-topo"><span>${NOME_UF[x.uf]}</span><strong>${x.n}</strong></div>
            <span class="barra-fundo"><span class="barra-cheia" style=${`width:${Math.max(3, (x.n / Math.max(1, d.ativos)) * 100)}%`}></span></span>
          </div>`)}
        </div>
      </div>

      ${d.andamento.length > 0 && html`<div class="cartao">
        <h2>Andamento das perícias</h2>
        ${d.andamento.map((p) => html`<a class="andamento" href=${`#/processos/${p.id}/fases`}>
          <div class="prazo-topo"><span class="proc-num pequeno">${formatarCNJ(p.numero_cnj)}</span><span class=${`status st-${p.status}`}>${NOME_STATUS[p.status]}</span></div>
          <div class="discreto">${p.comarca || p.tribunal || ''}</div>
          <${BarraProgresso} p=${p.progresso} compacta />
        </a>`)}
      </div>`}
    </div>`}
  </div>`;
}
