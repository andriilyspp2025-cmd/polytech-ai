import type { APIRoute } from 'astro';
import { BACKEND_URL, getApiFetcher, getSessionToken } from '../../lib/backend';

export const POST: APIRoute = async (context) => {
  const token = getSessionToken(context);
  if (!token) return Response.json({ error: 'Сесію не знайдено.' }, { status: 401 });
  const fetcher = getApiFetcher(context);
  const request: RequestInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: context.request.body,
  };
  const response = await (fetcher
    ? fetcher.fetch('https://api.internal/ocr', request)
    : fetch(BACKEND_URL + '/ocr', { ...request, duplex: 'half' } as RequestInit));
  return new Response(response.body, {
    status: response.status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
};
