import type { APIRoute } from 'astro';
import { backendMe, getApiFetcher, getSessionToken } from '../../lib/backend';

/**
 * Same-origin session check for the static frontend shell
 * (CSP connect-src is 'self', so the browser never calls the API directly).
 */
export const GET: APIRoute = async (Astro) => {
  const token = getSessionToken(Astro);
  if (!token) return new Response(JSON.stringify({ error: 'No session' }), { status: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  const res = await backendMe(token, getApiFetcher(Astro));
  return new Response(JSON.stringify(res.data), {
    status: res.ok ? 200 : res.status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
};
