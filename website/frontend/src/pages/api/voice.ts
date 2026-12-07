import type { APIRoute } from 'astro';
import { BACKEND_URL, getApiFetcher, getSessionToken } from '../../lib/backend';

/** Voice input proxy: forwards the E2E-encrypted audio blob to the API worker's /voice
 *  (Voxtral Mini STT), returns the encrypted transcript. CSP connect-src is 'self'. */
export const POST: APIRoute = async (Astro) => {
  const token = getSessionToken(Astro);
  if (!token) return Response.json({ error: 'not authenticated' }, { status: 401 });
  const body = await Astro.request.text();
  const fetcher = getApiFetcher(Astro);
  const res = await (fetcher
    ? fetcher.fetch('https://api.internal/voice', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body })
    : fetch(`${BACKEND_URL}/voice`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body }));
  const data: any = await res.json().catch(() => ({}));
  return Response.json(data, { status: res.ok ? 200 : res.status });
};
