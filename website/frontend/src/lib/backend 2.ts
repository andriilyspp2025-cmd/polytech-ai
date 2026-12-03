/** Server-side client for the NestJS backend. Runs only in Astro server code. */

const BACKEND_URL = (import.meta.env.BACKEND_URL || process.env.BACKEND_URL || 'http://localhost:3000').replace(/\/$/, '');

export { BACKEND_URL };

export async function backendLogin(email: string) {
  const res = await fetch(`${BACKEND_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function backendChat(token: string, message: string, history: Array<{ role: string; content: string }> = []) {
  const res = await fetch(`${BACKEND_URL}/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'Cache-Control': 'no-store',
    },
    body: JSON.stringify({ message, history: history.slice(-8) }),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function backendHistory(token: string) {
  const res = await fetch(`${BACKEND_URL}/chat/history`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.json().catch(() => ({ enabled: false, conversations: [] }));
}

export async function backendLogout(token: string) {
  await fetch(`${BACKEND_URL}/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => void 0);
}

export function getSessionToken(Astro: any): string | undefined {
  return Astro.cookies.get('polytech_session')?.value;
}
