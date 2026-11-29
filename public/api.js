// Perícias — conversa com o servidor. Toda chamada leva o cookie de sessão; um 401 avisa o app para pedir login.
export async function api(url, { method = 'GET', body } = {}) {
  const falha = (texto, status, dados = {}) => Object.assign(new Error(texto), { status, dados });
  let r;
  try {
    r = await fetch(url, {
      method, credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw falha('Sem conexão. Confira a internet e tente de novo.', 0);
  }
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && !url.startsWith('/api/auth/')) dispatchEvent(new Event('sessao-encerrada'));
  if (!r.ok) throw falha(d.erro || 'Não foi possível concluir. Tente de novo.', r.status, d);
  return d;
}
