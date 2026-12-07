import type { APIRoute } from 'astro';
import { getApiFetcher, getSessionToken } from '../../lib/backend';

export const GET: APIRoute = async (context) => {
  if (context.request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return new Response(null, { status: 426 });
  }
  if (context.request.headers.get('Origin') !== context.url.origin) {
    return new Response(null, { status: 403 });
  }
  const token = getSessionToken(context);
  if (!token) return new Response(null, { status: 401 });
  const api = getApiFetcher(context);
  if (!api) return new Response(null, { status: 503 });

  return api.fetch('https://api.internal/voice/live', {
    headers: { Upgrade: 'websocket', Authorization: 'Bearer ' + token },
  });
};
