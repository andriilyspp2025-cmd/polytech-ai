import type { APIRoute } from 'astro';
import { backendLogout, getSessionToken, getApiFetcher } from '../../lib/backend';

export const POST: APIRoute = async (Astro) => {
  const token = getSessionToken(Astro);
  if (token) await backendLogout(token, getApiFetcher(Astro));
  Astro.cookies.delete('polytech_session', { path: '/' });
  return Astro.redirect('/');
};
