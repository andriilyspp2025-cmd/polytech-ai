import type { APIRoute } from 'astro';
import { BACKEND_URL, getApiFetcher } from '../../lib/backend';


/** OTP step 1: ask the API to email a 6-digit code to the @lpnu.ua address. */
export const POST: APIRoute = async (Astro) => {
  const fd = await Astro.request.formData();
  const email = String(fd.get('email') || '').trim();
  const fetcher = getApiFetcher(Astro);
  const res = await (fetcher
    ? fetcher.fetch('https://api.internal/auth/request-code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) })
    : fetch(`${BACKEND_URL}/auth/request-code`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) }));
  const data: any = await res.json().catch(() => ({}));
  return Response.json({ ok: res.ok, status: res.status, data });
};
