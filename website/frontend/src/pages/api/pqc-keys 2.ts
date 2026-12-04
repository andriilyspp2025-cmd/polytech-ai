import type { APIRoute } from 'astro';
import { backendPqcKeys, getApiFetcher } from '../../lib/backend';

/**
 * Same-origin proxy for the API's public post-quantum keys
 * (CSP connect-src is 'self', so the browser never calls the API directly).
 */
export const GET: APIRoute = async (Astro) => {
  const res = await backendPqcKeys(getApiFetcher(Astro));
  return new Response(JSON.stringify(res.data), {
    status: res.ok ? 200 : res.status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
};
