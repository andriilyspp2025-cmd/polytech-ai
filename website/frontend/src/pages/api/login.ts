import type { APIRoute } from 'astro';
import { backendLogin, getApiFetcher } from '../../lib/backend';

/**
 * Login endpoint. Sets the httpOnly session cookie (Secure on https) AND
 * returns the token as JSON so the browser can keep it in sessionStorage for
 * E2E prompt encryption (HKDF key material) — the cookie alone stays httpOnly.
 */
export const POST: APIRoute = async (Astro) => {
  const fd = await Astro.request.formData();
  const email = String(fd.get('email') || '').trim();
  const grant = String(fd.get('grant') || '');
  const res = await backendLogin(email, getApiFetcher(Astro), grant || undefined);
  if (!res.ok || !res.data?.sessionToken) {
    return Response.json({ ok: false, error: res.data?.error || `Вхід не вдався (HTTP ${res.status})` }, { status: res.status === 401 || res.status === 403 ? res.status : 400 });
  }
  Astro.cookies.set('polytech_session', res.data.sessionToken, {
    httpOnly: true,
    secure: Astro.url.protocol === 'https:',
    sameSite: 'lax',
    path: '/',
    maxAge: res.data.ttlSec || 3600,
  });
  return Response.json({ ok: true, token: res.data.sessionToken, ttlSec: res.data.ttlSec });
};
