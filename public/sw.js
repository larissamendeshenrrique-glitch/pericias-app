// Perícias — cópia das telas do app no aparelho, para ele abrir rápido e mostrar um aviso claro sem internet.
// Os dados (processos, prazos, valores) nunca ficam guardados aqui: vêm sempre do servidor.

const APP = 'lm-app-v9';
const ESSENCIAIS = ['/', '/app.js', '/api.js', '/comum.js', '/processos.js', '/prazos.js', '/fases.js', '/financeiro.js', '/painel.js', '/importar.js', '/avisos.js', '/estilo.css', '/vendor/preact-htm.js', '/manifest.webmanifest',
  '/icone.svg', '/icone-192.png', '/logo.png'];

self.addEventListener('install', (e) => e.waitUntil((async () => {
  try { await (await caches.open(APP)).addAll(ESSENCIAIS); } catch { /* sem internet agora: guarda depois */ }
  await self.skipWaiting();
})()));

self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== APP) await caches.delete(k);
  await self.clients.claim();
})()));

// Telas: busca no servidor primeiro (versão mais nova); sem resposta em 4 segundos, usa a cópia.
async function daRede(e, req, chave) {
  const cache = await caches.open(APP);
  const rede = fetch(req).then((r) => {
    if (r.ok) e.waitUntil(cache.put(chave, r.clone()).catch(() => {}));
    return r;
  });
  const espera = new Promise((_, falhar) => { setTimeout(() => falhar(new Error('demora')), 4000); });
  try {
    return await Promise.race([rede, espera]);
  } catch {
    const copia = await cache.match(chave);
    return copia || rede;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') {
    e.respondWith(daRede(e, req, '/').catch(async () => (await caches.match('/')) || Response.error()));
    return;
  }
  if (ESSENCIAIS.includes(url.pathname) || url.pathname.startsWith('/vendor/')) {
    e.respondWith(daRede(e, req, url.pathname));
  }
});

// ---------- avisos de prazo (Etapa 4) ----------
// O aviso chega vazio. O aparelho pergunta ao app o que mostrar; assim nenhum dado de processo passa pelo
// serviço de notificações. Sem resposta do app (sem internet ou sessão vencida), mostra um aviso geral.

const BASE = { icon: '/icone-192.png', badge: '/icone-192.png', lang: 'pt-BR' };
const VISTOS = '/__avisos-vistos';
async function lerVistos() {
  try {
    const r = await (await caches.open('lm-avisos')).match(VISTOS);
    return r ? await r.json() : [];
  } catch { return []; }
}
async function gravarVistos(lista) {
  try {
    await (await caches.open('lm-avisos')).put(VISTOS, new Response(JSON.stringify(lista.slice(-300))));
  } catch { /* sem espaço: no pior caso, um aviso aparece de novo */ }
}

async function mostrarAvisos() {
  let avisos = [];
  let total = 0;
  try {
    const r = await fetch('/api/avisos/agora', { credentials: 'same-origin', cache: 'no-store' });
    if (r.ok) { const d = await r.json(); avisos = d.avisos || []; total = d.total || 0; }
  } catch { /* sem internet agora: mostra o aviso geral */ }
  if (!avisos.length) {
    return self.registration.showNotification('Perícias', {
      ...BASE, body: 'Há prazos para conferir hoje. Toque para abrir o app.', tag: 'prazos', data: { url: '/#/prazos' },
    });
  }
  const vistos = await lerVistos();
  const novos = avisos.filter((a) => !vistos.includes(a.id));
  await gravarVistos([...vistos, ...novos.map((a) => a.id)]);
  // Todo aviso que chega precisa mostrar algo: se tudo já foi mostrado, repõe o primeiro sem tocar de novo.
  if (!novos.length) {
    const a = avisos[0];
    return self.registration.showNotification(a.titulo, { ...BASE, body: a.texto, tag: a.tag, data: { url: a.url } });
  }
  const mostrar = novos.map((a) => self.registration.showNotification(a.titulo, {
    ...BASE, body: a.texto, tag: a.tag, renotify: true, data: { url: a.url },
  }));
  if (total > avisos.length) {
    mostrar.push(self.registration.showNotification('Mais prazos', {
      ...BASE, body: `Há mais ${total - avisos.length} prazo(s) para conferir. Toque para ver a lista.`, tag: 'mais-prazos', data: { url: '/#/prazos' },
    }));
  }
  return Promise.all(mostrar);
}
self.addEventListener('push', (e) => e.waitUntil(mostrarAvisos()));

// Toque no aviso: usa a janela do app que já estiver aberta; senão, abre uma nova.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil((async () => {
    const janelas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const aberta = janelas.find((j) => new URL(j.url).origin === self.location.origin);
    if (aberta) {
      await aberta.focus();
      aberta.postMessage({ abrir: url });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
