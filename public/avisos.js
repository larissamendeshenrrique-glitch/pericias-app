// Perícias — avisos de prazo (Etapa 4): ligar em cada aparelho, aviso de teste e Calendário do iPhone.
import { html, useState, useEffect } from './vendor/preact-htm.js';
import { api } from './api.js';

const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const instalado = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const suporta = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const deB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const quandoBR = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', {
  timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
}) : '—');

function nomeAparelho() {
  const ua = navigator.userAgent;
  const so = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (IOS && /Mac/.test(ua)) ? 'iPad'
    : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Computador';
  const nav = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) && !/Edg\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : 'Safari';
  return `${so} · ${nav}${instalado() ? ' (app)' : ''}`;
}
// inscrição feita com outra chave não recebe os avisos
function mesmaChave(sub, chave) {
  const atual = sub?.options?.applicationServerKey && new Uint8Array(sub.options.applicationServerKey);
  return !atual || !chave || (atual.length === chave.length && atual.every((x, i) => x === chave[i]));
}
async function estadoAvisos(chave) {
  if (!suporta()) return { motivo: IOS && !instalado() ? 'instalar' : 'sem_suporte' };
  if (Notification.permission === 'denied') return { motivo: 'bloqueado' };
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = reg && await reg.pushManager.getSubscription();
  return { ligado: !!sub && Notification.permission === 'granted' && mesmaChave(sub, chave && deB64url(chave)), sub };
}
const inscrever = (sub) => api('/api/avisos/inscricoes', { method: 'POST', body: { ...sub.toJSON(), aparelho: nomeAparelho() } });
const comPrazo = (p, ms) => Promise.race([p, new Promise((_, f) => { setTimeout(() => f(new DOMException('Tempo esgotado', 'TimeoutError')), ms); })]);

// Para o Painel: true/false se os avisos estão ligados neste aparelho; null quando não há como saber ou ligar aqui.
export async function avisosLigadosAqui() {
  const e = await estadoAvisos(null);
  if (e.motivo === 'sem_suporte' || e.motivo === 'instalar') return null;
  return !!e.ligado;
}

// Ao abrir o app: garante que o servidor conhece a inscrição deste aparelho.
export async function sincronizarAvisos() {
  try {
    if (!suporta() || Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = reg && await reg.pushManager.getSubscription();
    if (!sub) return;
    const { chave } = await api('/api/avisos');
    if (mesmaChave(sub, deB64url(chave))) await inscrever(sub);
  } catch { /* sem internet agora: confere na próxima abertura */ }
}

export function CartaoAvisos() {
  const [dados, setDados] = useState(null);
  const [estado, setEstado] = useState(null);
  const [m, setM] = useState({});
  const carregar = async () => {
    try {
      const d = await api('/api/avisos');
      setDados(d);
      const e = await estadoAvisos(d.chave).catch(() => ({ motivo: 'sem_suporte' }));
      setEstado(e);
      if (e.ligado) inscrever(e.sub).catch(() => {});
    } catch (x) { setM({ erro: x.message }); }
  };
  useEffect(() => { carregar(); }, []);

  const ligar = async () => {
    setM({ ocupado: true });
    try {
      const permissao = await Notification.requestPermission();
      if (permissao !== 'granted') {
        setM(permissao === 'denied' ? {} : { erro: 'Para ligar os avisos, toque em Permitir quando o aparelho perguntar.' });
        carregar();
        return;
      }
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      const chave = deB64url((dados || await api('/api/avisos')).chave);
      let sub = await reg.pushManager.getSubscription();
      if (sub && !mesmaChave(sub, chave)) { await sub.unsubscribe(); sub = null; }
      if (!sub) sub = await comPrazo(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chave }), 20000);
      await inscrever(sub);
      setM({ ok: 'Avisos ligados neste aparelho. Mande um aviso de teste para conferir.' });
      carregar();
    } catch (x) {
      setM({ erro: x instanceof DOMException || !x.message
        ? 'Não foi possível ligar os avisos neste aparelho. Confira a internet e tente de novo.' : x.message });
    }
  };
  const testar = async () => {
    setM({ ocupado: true });
    try {
      const r = await api('/api/avisos/teste', { method: 'POST' });
      setM(r.enviados ? { ok: `Aviso de teste enviado para ${r.enviados} aparelho(s). Deve chegar em alguns segundos.` }
        : { erro: 'O serviço de avisos não respondeu. Desligue e ligue os avisos de novo neste aparelho.' });
    } catch (x) { setM({ erro: x.message }); }
  };
  const desligar = async () => {
    setM({ ocupado: true });
    try {
      const sub = estado?.sub;
      if (sub) { await api('/api/avisos/inscricoes/remover', { method: 'POST', body: { endpoint: sub.endpoint } }); await sub.unsubscribe(); }
      setM({ ok: 'Avisos desligados neste aparelho.' });
      carregar();
    } catch (x) { setM({ erro: x instanceof DOMException ? 'Não foi possível desligar. Tente de novo.' : x.message }); }
  };
  const remover = async (id) => {
    if (!confirm('Parar de mandar avisos para esse aparelho?')) return;
    try { await api('/api/avisos/inscricoes/remover', { method: 'POST', body: { id } }); carregar(); }
    catch (x) { setM({ erro: x.message }); }
  };

  const aparelhos = dados?.inscricoes || [];
  return html`<div class="cartao" id="avisos">
    <h2>Avisos de prazo</h2>
    <p class="discreto">Chegam 7 dias antes, 3 dias antes, na véspera e no dia do vencimento, sempre a partir das 10h
      (horário de Brasília), mesmo com o app fechado. Prazo vencido avisa todo dia até você tocar em Concluir.
      Ligue em cada aparelho: no iPhone e no computador.</p>
    ${m.erro && html`<div class="erro" role="alert">${m.erro}</div>`}
    ${m.ok && html`<div class="ok">${m.ok}</div>`}
    ${!estado ? html`<p class="carregando">Conferindo este aparelho…</p>`
      : estado.motivo === 'instalar' ? html`<div class="aviso-conferir"><div>No iPhone, os avisos só funcionam pelo atalho.
          Crie o atalho (instruções logo acima), abra o app pelo ícone LM e volte aqui para ligar.</div></div>`
      : estado.motivo === 'sem_suporte' ? html`<p class="erro">Este navegador não recebe avisos. No computador, use Chrome, Edge ou Safari.</p>`
      : estado.motivo === 'bloqueado' ? html`<div class="erro">Os avisos foram bloqueados neste aparelho.
          ${IOS ? ' No iPhone: Ajustes → Notificações → Perícias → Permitir Notificações.' : ' Libere nas permissões do site, no cadeado ao lado do endereço.'}
          Depois volte aqui.</div>`
      : estado.ligado ? html`<div class="estado-avisos"><span class="selo s-concluido">Ligados neste aparelho</span>
          <div class="acoes-form">
            <button class="botao pequeno" onClick=${testar} disabled=${m.ocupado}>Mandar aviso de teste</button>
            <button class="botao secundario pequeno" onClick=${desligar} disabled=${m.ocupado}>Desligar neste aparelho</button>
          </div></div>`
      : html`<button class="botao" onClick=${ligar} disabled=${m.ocupado}>${m.ocupado ? 'Ligando…' : 'Ligar avisos neste aparelho'}</button>`}
    ${aparelhos.length > 0 && html`<div class="mt">
      <span class="rotulo">Aparelhos que recebem os avisos</span>
      ${aparelhos.map((a) => html`<div class="tipo-linha">
        <span class="tipo-nome">${a.aparelho || 'Aparelho'} <span class="discreto">· último aviso: ${quandoBR(a.ultimo_aviso_em)}</span></span>
        <button class="link-perigo" onClick=${() => remover(a.id)}>Remover</button>
      </div>`)}
    </div>`}
  </div>`;
}

export function CartaoCalendario() {
  const [caminho, setCaminho] = useState(undefined);
  const [m, setM] = useState({});
  useEffect(() => { api('/api/calendario').then((d) => setCaminho(d.caminho)).catch((x) => setM({ erro: x.message })); }, []);
  const novo = async (trocar) => {
    if (trocar && !confirm('Gerar um endereço novo? O endereço atual para de funcionar e será preciso assinar de novo nos aparelhos.')) return;
    try { setCaminho((await api('/api/calendario/novo', { method: 'POST' })).caminho); setM({}); } catch (x) { setM({ erro: x.message }); }
  };
  const desligar = async () => {
    if (!confirm('Desligar o calendário? Os prazos somem do Calendário dos aparelhos que assinaram.')) return;
    try { await api('/api/calendario/desligar', { method: 'POST' }); setCaminho(null); setM({ ok: 'Calendário desligado.' }); }
    catch (x) { setM({ erro: x.message }); }
  };
  const https = caminho ? `${location.origin}${caminho}` : '';
  const webcal = https.replace(/^https?:/, 'webcal:');
  const copiar = async () => {
    try { await navigator.clipboard.writeText(https); setM({ ok: 'Endereço copiado.' }); } catch { setM({ erro: 'Não deu para copiar. Toque e segure no endereço para copiar.' }); }
  };
  return html`<div class="cartao" id="calendario">
    <h2>Calendário do iPhone</h2>
    <p class="discreto">Segunda camada de lembrete: cada prazo em aberto aparece no Calendário no dia do vencimento,
      só com o tipo do prazo e o número do processo (nenhum nome de parte). Prazo concluído some; prorrogado muda de dia.
      O iPhone atualiza de tempos em tempos, então o aviso do app continua sendo o principal.</p>
    ${m.erro && html`<div class="erro" role="alert">${m.erro}</div>`}
    ${m.ok && html`<div class="ok">${m.ok}</div>`}
    ${caminho === undefined ? html`<p class="carregando">Carregando…</p>`
      : !caminho ? html`<button class="botao" onClick=${() => novo(false)}>Criar endereço do calendário</button>`
      : html`<div>
          <a class="botao" href=${webcal}>Assinar no iPhone</a>
          <ol class="passos mt">
            <li>No iPhone, toque em <strong>Assinar no iPhone</strong> e confirme em <strong>Assinar</strong>.</li>
            <li>Se aparecer a opção <strong>Remover Alertas</strong>, deixe desligada (assim o Calendário avisa às 10h do dia).</li>
            <li>Toque em <strong>OK</strong>. O calendário "Prazos · Perícias" aparece no app Calendário.</li>
          </ol>
          <p class="discreto">No computador (Google Agenda: "Adicionar por URL"; Mac: Arquivo → Nova Assinatura de Calendário), use este endereço:</p>
          <div class="endereco">${https}</div>
          <div class="acoes-form">
            <button class="botao secundario pequeno" onClick=${copiar}>Copiar endereço</button>
            <button class="botao secundario pequeno" onClick=${() => novo(true)}>Gerar endereço novo</button>
            <button class="link-perigo" onClick=${desligar}>Desligar</button>
          </div>
          <p class="discreto">Não compartilhe este endereço: quem tiver o endereço vê os números dos processos e as datas.</p>
        </div>`}
  </div>`;
}
