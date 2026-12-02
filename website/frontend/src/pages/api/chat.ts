import type { APIRoute } from 'astro';
import { backendChat, getSessionToken } from '../../lib/backend';
import { renderAnswer, esc } from '../../lib/render';

/** HTMX endpoint: returns an HTML fragment with the user + assistant messages. */
export const POST: APIRoute = async (Astro) => {
  const token = getSessionToken(Astro);
  if (!token) {
    return new Response('<div class="msg ai">Сесію не знайдено — <a href="/login">увійдіть</a>.</div>', {
      status: 401,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  const fd = await Astro.request.formData();
  const message = String(fd.get('message') || '').trim();
  if (!message) {
    return new Response('', { status: 204 });
  }

  const res = await backendChat(token, message);
  if (!res.ok) {
    const err = esc(res.data?.error || `Помилка ${res.status}`);
    return new Response(`<div class="msg ai">⚠️ ${err}</div>`, {
      status: 200, // keep HTMX in the messages flow
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }

  const d = res.data;
  const sources = (d.sources || [])
    .map((s: string) => `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer nofollow">${esc(s)}</a>`)
    .join('<br/>');
  const tools = (d.toolCalls || [])
    .map((t: any) => `<code>${esc(t.name)}</code>`)
    .join(' ');

  const html = `
    <div class="msg user">${esc(message)}</div>
    <div class="msg ai">
      ${renderAnswer(d.answer || '')}
      ${sources ? `<div class="sources"><b>Джерела:</b><br/>${sources}</div>` : ''}
      ${tools ? `<div class="tools">інструменти агента: ${tools}</div>` : ''}
    </div>`;

  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
};
