/** Server-side client for the Polytech AI API worker.
 * Runs only in Astro server code. Prefers the Cloudflare service binding
 * (env.API) when present; falls back to the public BACKEND_URL. */

const BACKEND_URL = (import.meta.env.BACKEND_URL || process.env.BACKEND_URL || 'http://localhost:3000').replace(/\/$/, '');

export { BACKEND_URL };

/** Cloudflare service binding fetcher, if the runtime exposes it. */
export function getApiFetcher(Astro: any): { fetch: (url: string, init?: any) => Promise<Response> } | undefined {
  return Astro?.locals?.runtime?.env?.API;
}

function apiFetch(fetcher: any, path: string, init?: any): Promise<Response> {
  if (fetcher) return fetcher.fetch(`https://api.internal${path}`, init); // host is ignored by service bindings
  return fetch(`${BACKEND_URL}${path}`, init);
}

export async function backendLogin(email: string, fetcher?: any) {
  const res = await apiFetch(fetcher, '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function backendChat(token: string, message: string, history: Array<{ role: string; content: string }> = [], fetcher?: any, enc?: string) {
  const res = await apiFetch(fetcher, '/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'Cache-Control': 'no-store',
    },
    body: JSON.stringify(enc ? { enc: JSON.parse(enc) } : { message, history: history.slice(-8) }),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function backendHistory(token: string, fetcher?: any) {
  const res = await apiFetch(fetcher, '/chat/history', {
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.json().catch(() => ({ enabled: false, conversations: [] }));
}

export async function backendLogout(token: string, fetcher?: any) {
  await apiFetch(fetcher, '/auth/logout', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => void 0);
}

export function getSessionToken(Astro: any): string | undefined {
  return Astro.cookies.get('polytech_session')?.value;
}
