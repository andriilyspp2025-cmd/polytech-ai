import type { APIRoute } from 'astro';
import { backendDeleteAccount, getApiFetcher, getSessionToken } from '../../lib/backend';

/** Right to be forgotten: forward to the API worker, then drop the local session cookie. */
export const POST: APIRoute = async (Astro) => {
  const token = getSessionToken(Astro);
  if (!token) return Response.json({ error: 'not authenticated' }, { status: 401 });
  const res = await backendDeleteAccount(token, getApiFetcher(Astro));
  Astro.cookies.delete('polytech_session', { path: '/' });
  return Response.json(res.data, { status: res.ok ? 200 : res.status });
};
