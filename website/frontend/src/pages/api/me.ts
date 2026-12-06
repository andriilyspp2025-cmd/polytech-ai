import type { APIRoute } from 'astro';
import { backendMe, getApiFetcher, getSessionToken } from '../../lib/backend';

/**
 * Same-origin session check for the static frontend shell
 * (CSP connect-src is 'self', so the browser never calls the API directly).
 * Always 200 with { authenticated } — a non-2xx here would show up as a
 * console error on every logged-out page load.
 */
export const GET: APIRoute = async (Astro) => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const token = getSessionToken(Astro);
  if (!token) return new Response(JSON.stringify({ authenticated: false }), { status: 200, headers });
  const res = await backendMe(token, getApiFetcher(Astro));
  return new Response(JSON.stringify({ authenticated: res.ok, email: res.ok ? res.data?.email : undefined }), { status: 200, headers });
};
