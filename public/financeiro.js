// Perícias — financeiro (Etapa 6): honorários, parcelas, recebimentos com retenções e baixa de saldo,
// por processo e na visão geral do ano. Valores em centavos; o app não calcula imposto (retenção é informada).
import { html, useState, useEffect } from './vendor/preact-htm.js';
import { api } from './api.js';
import {
  TIPOS_HONORARIO, NOME_TIPO_HONORARIO, ORIGENS, NOME_ORIGEM, NOME_UF, NOME_STATUS, reais, paraCentavos, centavosParaTexto,
  dividirParcelas, somarMeses, somaRetencoes, dataBR, hojeBR, formatarCNJ,
} from './comum.js';

const Erro = ({ msg }) => (msg ? html`<div class="erro" role="alert">${msg}</div>` : null);
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

// Campo de dinheiro: aceita "1.234,56" ou "1234,56"; ao sair do campo, formata.
function CampoReais({ id, rotulo, valor, mudar, dica }) {
  const c = paraCentavos(valor);
  return html`<div class="campo">
    <label for=${id}>${rotulo}</label>
    <div class="reais"><span>R$</span>
      <input id=${id} inputmode="decimal" autocomplete="off" placeholder="0,00" value=${valor}
        onInput=${(e) => mudar(e.currentTarget.value)} onBlur=${() => { if (c != null) mudar(centavosParaTexto(c)); }} />
    </div>
    ${valor && c == null ? html`<p class="dica erro-texto">Valor inválido. Use, por exemplo, 1.234,56.</p>` : dica && html`<p class="dica">${dica}</p>`}
  </div>`;
}
const cent = (t) => (t === '' || t == null ? 0 : paraCentavos(t));

// ---------- aba Financeiro do processo ----------

export function FinanceiroDoProcesso({ id, mudou }) {
  const [d, setD] = useState(null);
  const [erro, setErro] = useState('');
  const [form, setForm] = useState(null); // 'honorario' | 'parcelas' | 'recebimento' | 'baixa'
  const carregar = () => api(`/api/processos/${id}/financeiro`).then(setD).catch((x) => setErro(x.message));
  useEffect(() => { carregar(); }, [id]);
  if (!d) return erro ? html`<${Erro} msg=${erro} />` : html`<p class="carregando">Carregando…</p>`;
  const pronto = () => { setForm(null); carregar(); mudou?.(); };
  const apagar = async (url, pergunta) => {
    if (!confirm(pergunta)) return;
    setErro('');
    try { await api(url, { method: 'DELETE' }); carregar(); mudou?.(); } catch (x) { setErro(x.message); }
  };
  const r = d.resumo;
  const parcelasAbertas = d.parcelas.filter((p) => !p.paga_em);
  const hoje = hojeBR();

  return html`<div>
    <${Erro} msg=${erro} />
    <div class="cartao">
      <h2>Resumo</h2>
      ${r.pendente == null
        ? html`<p class="discreto">Ainda sem honorários arbitrados ou contratados. Registre o valor em "Honorários", abaixo.</p>`
        : html`<div class="numeros">
            ${r.arbitrado != null && html`<div><span>Arbitrado</span><strong>${reais(r.arbitrado)}</strong></div>`}
            ${r.contratado != null && html`<div><span>Contratado</span><strong>${reais(r.contratado)}</strong></div>`}
            <div><span>Recebido (bruto)</span><strong>${reais(r.recebido_bruto)}</strong></div>
            <div><span>Retenções</span><strong>${reais(r.retencoes)}</strong></div>
            <div><span>Recebido (líquido)</span><strong>${reais(r.recebido_liquido)}</strong></div>
            <div class="destaque"><span>Pendente</span><strong>${reais(r.pendente)}</strong></div>
            ${r.adiantado > 0 && html`<div><span>Dos quais adiantamento</span><strong>${reais(r.adiantado)}</strong></div>`}
            ${r.baixado > 0 && html`<div><span>Baixa no saldo</span><strong>${reais(r.baixado)}</strong></div>`}
          </div>
          ${r.excedente > 0 && html`<p class="alerta-conta">O recebido passa da base em ${reais(r.excedente)}. Confira os valores.</p>`}`}
      ${d.baixas.map((b) => html`<div class="linha-fin">
        <span>Baixa em ${dataBR(b.data)}: <strong>${reais(b.valor_centavos)}</strong> <span class="discreto">· ${b.motivo}</span></span>
        <button class="link" onClick=${() => apagar(`/api/baixas/${b.id}`, `Desfazer a baixa de ${reais(b.valor_centavos)}? O valor volta para o pendente.`)}>Desfazer</button>
      </div>`)}
      ${r.pendente > 0 && form !== 'baixa' && html`<button class="link-perigo mt" onClick=${() => setForm('baixa')}>Dar baixa no saldo…</button>`}
      ${form === 'baixa' && html`<${FormBaixa} id=${id} pendente=${r.pendente} pronto=${pronto} cancelar=${() => setForm(null)} />`}
    </div>

    <div class="cartao">
      <div class="barra-titulo"><h2 class="sem-margem">Honorários</h2>
        ${form !== 'honorario' && html`<button class="botao pequeno" onClick=${() => setForm('honorario')}>+ Registrar valor</button>`}</div>
      ${form === 'honorario' && html`<${FormHonorario} id=${id} pronto=${pronto} cancelar=${() => setForm(null)} />`}
      ${d.valores.length === 0 && form !== 'honorario' && html`<p class="discreto">Nenhum valor registrado. Registre a proposta, o arbitramento ou o contrato.</p>`}
      ${TIPOS_HONORARIO.map(([tipo, nome]) => {
        const l = d.valores.filter((v) => v.tipo === tipo);
        return l.length ? html`<div class="grupo-fin"><span class="rotulo">${nome}${l.length > 1 ? 's' : ''}</span>
          ${l.map((v, i) => html`<div class=${`linha-fin ${i ? 'antigo' : ''}`}>
            <span><strong>${reais(v.valor_centavos)}</strong> <span class="discreto">· ${dataBR(v.data)}${v.horas ? ` · ${String(v.horas).replace('.', ',')} h × ${reais(v.valor_hora_centavos)}` : ''}${v.observacao ? ` · ${v.observacao}` : ''}</span>
              ${i === 0 && l.length > 1 ? html` <span class="selo s-concluido">vigente</span>` : ''}</span>
            <button class="link-perigo" onClick=${() => apagar(`/api/honorarios/${v.id}`, `Apagar o valor ${nome.toLowerCase()} de ${reais(v.valor_centavos)}? Use só para registro feito por engano.`)}>Apagar</button>
          </div>`)}
        </div>` : null;
      })}
    </div>

    <div class="cartao">
      <div class="barra-titulo"><h2 class="sem-margem">Parcelas</h2>
        ${form !== 'parcelas' && html`<button class="botao pequeno secundario" onClick=${() => setForm('parcelas')}>+ Parcelas</button>`}</div>
      ${form === 'parcelas' && html`<${FormParcelas} id=${id} sugestao=${r.pendente || 0} pronto=${pronto} cancelar=${() => setForm(null)} />`}
      ${d.parcelas.length === 0 && form !== 'parcelas' && html`<p class="discreto">Sem parcelamento. Use se os honorários forem pagos em partes.</p>`}
      ${d.parcelas.map((p) => html`<div class="linha-fin">
        <span>${p.numero}ª · vence ${dataBR(p.vencimento)} · <strong>${reais(p.valor_centavos)}</strong>
          ${p.paga_em ? html` <span class="selo s-concluido">paga em ${dataBR(p.paga_em)}</span>`
            : p.vencimento < hoje ? html` <span class="selo s-vencido">vencida</span>` : html` <span class="selo">em aberto</span>`}</span>
        ${!p.paga_em && html`<button class="link-perigo" onClick=${() => apagar(`/api/parcelas/${p.id}`, `Apagar a ${p.numero}ª parcela?`)}>Apagar</button>`}
      </div>`)}
    </div>

    <div class="cartao">
      <div class="barra-titulo"><h2 class="sem-margem">Recebimentos</h2>
        ${form !== 'recebimento' && html`<button class="botao pequeno" onClick=${() => setForm('recebimento')}>+ Recebimento</button>`}</div>
      ${form === 'recebimento' && html`<${FormRecebimento} id=${id} parcelas=${parcelasAbertas} pronto=${pronto} cancelar=${() => setForm(null)} />`}
      ${d.recebimentos.length === 0 && form !== 'recebimento' && html`<p class="discreto">Nenhum recebimento lançado.</p>`}
      ${d.recebimentos.map((x) => {
        const ret = somaRetencoes(x);
        const parc = d.parcelas.find((p) => p.id === x.parcela_id);
        return html`<div class="recebimento">
          <div class="linha-fin">
            <span><strong>${reais(x.bruto_centavos)}</strong> <span class="discreto">· ${dataBR(x.data)} · ${NOME_ORIGEM[x.origem]}</span>
              ${x.adiantamento ? html` <span class="selo">adiantamento</span>` : ''}${parc ? html` <span class="selo">${parc.numero}ª parcela</span>` : ''}</span>
            <button class="link-perigo" onClick=${() => apagar(`/api/recebimentos/${x.id}`, `Apagar o recebimento de ${reais(x.bruto_centavos)} de ${dataBR(x.data)}?`)}>Apagar</button>
          </div>
          ${ret > 0 && html`<div class="discreto pequeno-fin">Retenções: ${[['IR', x.ir_centavos], ['INSS', x.inss_centavos], ['ISS', x.iss_centavos], ['outras', x.outras_centavos]]
            .filter(([, v]) => v).map(([n, v]) => `${n} ${reais(v)}`).join(' · ')} — líquido <strong>${reais(x.bruto_centavos - ret)}</strong></div>`}
          ${x.observacao && html`<div class="discreto pequeno-fin">${x.observacao}</div>`}
        </div>`;
      })}
    </div>
  </div>`;
}

function useEnvio(pronto) {
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const enviar = async (fn) => {
    setErro(''); setSalvando(true);
    try { await fn(); pronto(); } catch (x) { setErro(x.message); setSalvando(false); }
  };
  return { erro, setErro, salvando, enviar };
}

function FormHonorario({ id, pronto, cancelar }) {
  const [f, setF] = useState({ tipo: 'proposto', data: hojeBR(), horas: '', valor_hora: '', valor: '', observacao: '' });
  const { erro, setErro, salvando, enviar } = useEnvio(pronto);
  const horas = f.horas === '' ? null : Number(String(f.horas).replace(',', '.'));
  const vh = paraCentavos(f.valor_hora);
  const calculado = horas && vh ? Math.round(horas * vh) : null;
  const set = (k) => (v) => {
    const n = { ...f, [k]: typeof v === 'string' ? v : v.currentTarget.value };
    // horas × valor da hora preenche o total (que continua podendo ser mudado)
    const h = n.horas === '' ? null : Number(String(n.horas).replace(',', '.'));
    const x = paraCentavos(n.valor_hora);
    if ((k === 'horas' || k === 'valor_hora') && h && x) n.valor = centavosParaTexto(Math.round(h * x));
    setF(n);
  };
  const salvar = (e) => {
    e.preventDefault();
    const valor = paraCentavos(f.valor);
    if (!valor) return setErro('Informe o valor total.');
    if (f.horas !== '' && !(horas > 0)) return setErro('Horas: use um número, por exemplo 38 ou 38,5.');
    enviar(() => api(`/api/processos/${id}/honorarios`, { method: 'POST', body: {
      tipo: f.tipo, data: f.data, horas, valor_hora_centavos: vh || null, valor_centavos: valor, observacao: f.observacao,
    } }));
  };
  return html`<form class="sub-form" onSubmit=${salvar} novalidate>
    <${Erro} msg=${erro} />
    <div class="grade">
      <div class="campo"><label for="h-tipo">Tipo</label>
        <select id="h-tipo" value=${f.tipo} onChange=${set('tipo')}>${TIPOS_HONORARIO.map(([v, n]) => html`<option value=${v}>${n}</option>`)}</select></div>
      <div class="campo"><label for="h-data">${f.tipo === 'arbitrado' ? 'Data da decisão' : f.tipo === 'contratado' ? 'Data do contrato' : 'Data da proposta'}</label>
        <input id="h-data" type="date" value=${f.data} onInput=${set('data')} /></div>
      <div class="campo"><label for="h-horas">Horas (opcional)</label>
        <input id="h-horas" inputmode="decimal" placeholder="Ex.: 40" value=${f.horas} onInput=${set('horas')} /></div>
      <${CampoReais} id="h-vh" rotulo="Valor da hora (opcional)" valor=${f.valor_hora} mudar=${set('valor_hora')} />
    </div>
    <${CampoReais} id="h-valor" rotulo="Valor total" valor=${f.valor} mudar=${set('valor')}
      dica=${calculado ? `${String(horas).replace('.', ',')} h × ${reais(vh)} = ${reais(calculado)}` : ''} />
    <div class="campo"><label for="h-obs">Observação (opcional)</label>
      <input id="h-obs" maxlength="200" placeholder="Ex.: após impugnação; ID da decisão" value=${f.observacao} onInput=${set('observacao')} /></div>
    <div class="acoes-form">
      <button class="botao pequeno" type="submit" disabled=${salvando}>${salvando ? 'Salvando…' : 'Registrar'}</button>
      <button type="button" class="botao secundario pequeno" onClick=${cancelar}>Cancelar</button>
    </div>
  </form>`;
}

function FormParcelas({ id, sugestao, pronto, cancelar }) {
  const [f, setF] = useState({ quantidade: '2', primeiro: hojeBR(), total: sugestao ? centavosParaTexto(sugestao) : '' });
  const { erro, setErro, salvando, enviar } = useEnvio(pronto);
  const n = Number(f.quantidade), total = paraCentavos(f.total);
  const previa = n >= 1 && n <= 60 && total && f.primeiro ? dividirParcelas(total, n).map((v, i) => [somarMeses(f.primeiro, i), v]) : [];
  const salvar = (e) => {
    e.preventDefault();
    if (!previa.length) return setErro('Preencha a quantidade (1 a 60), o primeiro vencimento e o valor total.');
    enviar(() => api(`/api/processos/${id}/parcelas`, { method: 'POST', body: { quantidade: n, primeiro_vencimento: f.primeiro, valor_total_centavos: total } }));
  };
  return html`<form class="sub-form" onSubmit=${salvar} novalidate>
    <${Erro} msg=${erro} />
    <div class="grade">
      <div class="campo"><label for="p-n">Quantas parcelas (mensais)</label>
        <input id="p-n" type="number" inputmode="numeric" min="1" max="60" value=${f.quantidade} onInput=${(e) => setF({ ...f, quantidade: e.currentTarget.value })} /></div>
      <div class="campo"><label for="p-1">Primeiro vencimento</label>
        <input id="p-1" type="date" value=${f.primeiro} onInput=${(e) => setF({ ...f, primeiro: e.currentTarget.value })} /></div>
    </div>
    <${CampoReais} id="p-total" rotulo="Valor total a parcelar" valor=${f.total} mudar=${(v) => setF({ ...f, total: v })} />
    ${previa.length > 0 && html`<p class="dica">${previa.map(([dt, v], i) => `${i + 1}ª ${dataBR(dt)}: ${reais(v)}`).join(' · ')}</p>`}
    <div class="acoes-form">
      <button class="botao pequeno" type="submit" disabled=${salvando}>${salvando ? 'Salvando…' : 'Criar parcelas'}</button>
      <button type="button" class="botao secundario pequeno" onClick=${cancelar}>Cancelar</button>
    </div>
  </form>`;
}

function FormRecebimento({ id, parcelas, pronto, cancelar }) {
  const [f, setF] = useState({ data: hojeBR(), bruto: '', ir: '', inss: '', iss: '', outras: '', origem: 'alvara', adiantamento: false, parcela_id: '', observacao: '' });
  const { erro, setErro, salvando, enviar } = useEnvio(pronto);
  const set = (k) => (v) => setF({ ...f, [k]: typeof v === 'string' ? v : v.currentTarget.value });
  const bruto = paraCentavos(f.bruto);
  const ret = ['ir', 'inss', 'iss', 'outras'].map((k) => cent(f[k]));
  const retOk = ret.every((v) => v != null);
  const somaRet = retOk ? ret.reduce((a, b) => a + b, 0) : 0;
  const escolherParcela = (e) => {
    const pid = e.currentTarget.value;
    const p = parcelas.find((x) => String(x.id) === pid);
    setF({ ...f, parcela_id: pid, bruto: p && !f.bruto ? centavosParaTexto(p.valor_centavos) : f.bruto });
  };
  const salvar = (e) => {
    e.preventDefault();
    if (!bruto) return setErro('Informe o valor bruto recebido.');
    if (!retOk) return setErro('Uma das retenções está com valor inválido.');
    if (somaRet > bruto) return setErro('As retenções somam mais que o valor bruto.');
    enviar(() => api(`/api/processos/${id}/recebimentos`, { method: 'POST', body: {
      data: f.data, bruto_centavos: bruto, ir_centavos: ret[0], inss_centavos: ret[1], iss_centavos: ret[2], outras_centavos: ret[3],
      origem: f.origem, adiantamento: f.adiantamento, parcela_id: f.parcela_id || null, observacao: f.observacao,
    } }));
  };
  return html`<form class="sub-form" onSubmit=${salvar} novalidate>
    <${Erro} msg=${erro} />
    <div class="grade">
      <div class="campo"><label for="r-data">Data do recebimento</label>
        <input id="r-data" type="date" max=${hojeBR()} value=${f.data} onInput=${set('data')} /></div>
      <div class="campo"><label for="r-origem">Origem</label>
        <select id="r-origem" value=${f.origem} onChange=${set('origem')}>${ORIGENS.map(([v, n]) => html`<option value=${v}>${n}</option>`)}</select></div>
      ${parcelas.length > 0 && html`<div class="campo"><label for="r-parc">Parcela (opcional)</label>
        <select id="r-parc" value=${f.parcela_id} onChange=${escolherParcela}>
          <option value="">Nenhuma</option>
          ${parcelas.map((p) => html`<option value=${String(p.id)}>${p.numero}ª · ${dataBR(p.vencimento)} · ${reais(p.valor_centavos)}</option>`)}
        </select></div>`}
      <${CampoReais} id="r-bruto" rotulo="Valor bruto" valor=${f.bruto} mudar=${set('bruto')} />
    </div>
    <span class="rotulo">Retenções (se houve; o app não calcula imposto)</span>
    <div class="grade quatro">
      <${CampoReais} id="r-ir" rotulo="IR" valor=${f.ir} mudar=${set('ir')} />
      <${CampoReais} id="r-inss" rotulo="INSS" valor=${f.inss} mudar=${set('inss')} />
      <${CampoReais} id="r-iss" rotulo="ISS" valor=${f.iss} mudar=${set('iss')} />
      <${CampoReais} id="r-outras" rotulo="Outras" valor=${f.outras} mudar=${set('outras')} />
    </div>
    ${bruto && retOk ? html`<p class="conta-venc">Líquido: <strong>${reais(bruto - somaRet)}</strong>${somaRet ? html` <span class="discreto">(retenções ${reais(somaRet)})</span>` : ''}</p>` : ''}
    <label class="marcar"><input type="checkbox" checked=${f.adiantamento} onChange=${(e) => setF({ ...f, adiantamento: e.currentTarget.checked })} />
      É adiantamento (art. 465, § 4º, do CPC: até 50% no início dos trabalhos)</label>
    <div class="campo"><label for="r-obs">Observação (opcional)</label>
      <input id="r-obs" maxlength="200" placeholder="Ex.: alvará nº…" value=${f.observacao} onInput=${set('observacao')} /></div>
    <div class="acoes-form">
      <button class="botao pequeno" type="submit" disabled=${salvando}>${salvando ? 'Salvando…' : 'Lançar recebimento'}</button>
      <button type="button" class="botao secundario pequeno" onClick=${cancelar}>Cancelar</button>
    </div>
  </form>`;
}

function FormBaixa({ id, pendente, pronto, cancelar }) {
  const [f, setF] = useState({ valor: centavosParaTexto(pendente), motivo: '', data: hojeBR() });
  const { erro, setErro, salvando, enviar } = useEnvio(pronto);
  const salvar = (e) => {
    e.preventDefault();
    const v = paraCentavos(f.valor);
    if (!v) return setErro('Informe o valor da baixa.');
    if (v > pendente) return setErro(`A baixa não pode passar do pendente (${reais(pendente)}).`);
    if (!f.motivo.trim()) return setErro('Informe o motivo da baixa.');
    enviar(() => api(`/api/processos/${id}/baixas`, { method: 'POST', body: { valor_centavos: v, motivo: f.motivo, data: f.data } }));
  };
  return html`<form class="sub-form perigo-suave" onSubmit=${salvar} novalidate>
    <p class="discreto">Use quando o saldo não vai mais ser recebido. O valor sai dos pendentes e a baixa fica no histórico. Dá para desfazer.</p>
    <${Erro} msg=${erro} />
    <div class="grade">
      <${CampoReais} id="b-valor" rotulo="Valor da baixa" valor=${f.valor} mudar=${(v) => setF({ ...f, valor: v })} />
      <div class="campo"><label for="b-data">Data</label>
        <input id="b-data" type="date" value=${f.data} onInput=${(e) => setF({ ...f, data: e.currentTarget.value })} /></div>
    </div>
    <div class="campo"><label for="b-mot">Motivo</label>
      <input id="b-mot" maxlength="200" placeholder="Ex.: destituição; acordo entre as partes; encerrado sem laudo" value=${f.motivo}
        onInput=${(e) => setF({ ...f, motivo: e.currentTarget.value })} /></div>
    <div class="acoes-form">
      <button class="botao pequeno vermelho" type="submit" disabled=${salvando}>${salvando ? 'Salvando…' : 'Dar baixa'}</button>
      <button type="button" class="botao secundario pequeno" onClick=${cancelar}>Cancelar</button>
    </div>
  </form>`;
}

// ---------- página Financeiro (todos os processos) ----------

export function PaginaFinanceiro() {
  const [ano, setAno] = useState(hojeBR().slice(0, 4));
  const [d, setD] = useState(null);
  const [erro, setErro] = useState('');
  useEffect(() => { setD(null); api(`/api/financeiro?ano=${ano}`).then(setD).catch((x) => setErro(x.message)); }, [ano]);
  const anoAtual = ano === hojeBR().slice(0, 4);
  const maior = d ? Math.max(1, ...d.meses.map((m) => m.bruto)) : 1;
  const porMes = d ? Object.fromEntries(d.meses.map((m) => [m.mes, m])) : {};
  const Barras = ({ itens, nome }) => {
    const top = Math.max(1, ...itens.map((x) => x.bruto));
    return itens.length ? itens.map((x) => html`<div class="barra-linha">
      <span class="barra-nome">${nome(x.chave)}</span>
      <span class="barra-fundo"><span class="barra-cheia" style=${`width:${Math.max(2, (x.bruto / top) * 100)}%`}></span></span>
      <span class="barra-valor">${reais(x.bruto)}</span>
    </div>`) : html`<p class="discreto">Sem recebimentos em ${ano}.</p>`;
  };
  return html`<div>
    <div class="barra-titulo"><h1>Financeiro</h1>
      ${d && html`<select class="ano" value=${ano} onChange=${(e) => setAno(e.currentTarget.value)} aria-label="Ano">
        ${d.anos.map((a) => html`<option value=${a}>${a}</option>`)}</select>`}</div>
    <${Erro} msg=${erro} />
    ${!d && !erro && html`<p class="carregando">Carregando…</p>`}
    ${d && html`<div>
      <div class="cartoes-num">
        <div class="cartao"><span>Receita bruta em ${ano}</span><strong>${reais(d.total.bruto)}</strong></div>
        <div class="cartao"><span>Receita líquida em ${ano}</span><strong>${reais(d.total.liquido)}</strong></div>
        <div class="cartao"><span>Retenções em ${ano}</span><strong>${reais(d.total.retencoes)}</strong></div>
        ${anoAtual && html`<div class="cartao"><span>Recebido neste mês</span><strong>${reais(d.mes_atual?.bruto ?? 0)}</strong></div>`}
        <div class="cartao destaque"><span>Honorários pendentes (todos os anos)</span><strong>${reais(d.total_pendente)}</strong></div>
      </div>
      <p class="discreto">Receita pelo regime de caixa: conta na data em que o dinheiro entrou.</p>

      <div class="cartao">
        <h2>Receita por mês · ${ano}</h2>
        <div class="tabela-meses">
          <div class="tm-cab"><span>Mês</span><span>Bruta</span><span>Líquida</span></div>
          ${MESES.map((nome, i) => {
            const m = porMes[String(i + 1).padStart(2, '0')];
            return html`<div class=${`tm-linha ${m ? '' : 'sem-valor'}`}>
              <span>${nome}</span>
              <span class="tm-bruta"><span class="barra-fundo"><span class="barra-cheia" style=${`width:${m ? Math.max(2, (m.bruto / maior) * 100) : 0}%`}></span></span>${m ? reais(m.bruto) : '—'}</span>
              <span>${m ? reais(m.bruto - m.retencoes) : '—'}</span>
            </div>`;
          })}
          <div class="tm-linha total"><span>Total</span><span>${reais(d.total.bruto)}</span><span>${reais(d.total.liquido)}</span></div>
        </div>
      </div>

      <div class="grade">
        <div class="cartao"><h2>Por estado · ${ano}</h2><${Barras} itens=${d.por_uf} nome=${(uf) => NOME_UF[uf] || uf} /></div>
        <div class="cartao"><h2>Por tribunal · ${ano}</h2><${Barras} itens=${d.por_tribunal} nome=${(t) => t} /></div>
      </div>

      <div class="cartao">
        <h2>Pendentes por processo</h2>
        ${d.pendentes.length === 0 && html`<p class="discreto">Nenhum honorário pendente.</p>`}
        ${d.pendentes.map((p) => html`<a class="item-prazo" href=${`#/processos/${p.id}/financeiro`}>
          <div class="prazo-topo"><span class="proc-num pequeno">${formatarCNJ(p.numero_cnj)}</span><strong>${reais(p.pendente)}</strong></div>
          <div class="discreto">${[p.autor && p.reu ? `${p.autor} × ${p.reu}` : p.autor || p.reu, p.comarca || p.tribunal, NOME_STATUS[p.status]].filter(Boolean).join(' · ')}</div>
          <div class="discreto">Base ${reais(p.base)} · recebido ${reais(p.recebido)}${p.proxima_parcela ? ` · próxima parcela: ${p.proxima_parcela.numero}ª em ${dataBR(p.proxima_parcela.vencimento)}` : ''}</div>
        </a>`)}
      </div>
    </div>`}
  </div>`;
}
