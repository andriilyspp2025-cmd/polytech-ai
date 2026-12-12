import type { APIRoute } from 'astro';
import { BACKEND_URL, getApiFetcher, getSessionToken } from '../../lib/backend';

/** Read-aloud proxy: forwards the E2E-encrypted text blob to the API worker's /tts
 *  (Voxtral TTS 3, Ukrainian voice), returns the encrypted mp3. CSP connect-src is 'self'. */
export const POST: APIRoute = async (Astro) => {
  const token = getSessionToken(Astro);
  if (!token) return Response.json({ error: 'not authenticated' }, { status: 401 });
  const body = await Astro.request.text();
  const fetcher = getApiFetcher(Astro);
  const res = await (fetcher
    ? fetcher.fetch('https://api.internal/tts', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body })
    : fetch(`${BACKEND_URL}/tts`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body }));
  const data: any = await res.json().catch(() => ({}));
  return Response.json(data, { status: res.ok ? 200 : res.status });
};
