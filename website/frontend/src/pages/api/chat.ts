import type { APIRoute } from 'astro';
import { getSessionToken } from '../../lib/backend';
import { renderAnswer, esc } from '../../lib/render';

const BACKEND_URL = (import.meta.env.BACKEND_URL || process.env.BACKEND_URL || 'http://localhost:3000').replace(/\/$/, '');

/**
 * HTMX endpoint. If the browser sent an E2E-encrypted prompt (`enc`), the
 * ciphertext is forwarded as-is and the encrypted answer is wrapped in HTML
 * shells carrying `data-enc` — decrypted client-side only. Plaintext fallback
 * is kept for API/tests when E2E_ENFORCE is off.
 */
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
  const encRaw = String(fd.get('enc') || '').trim();
  if (!message && !encRaw) return new Response('', { status: 204 });

  const body: Record<string, unknown> = encRaw ? { enc: JSON.parse(encRaw) } : { message };
  const res = await fetch(`${BACKEND_URL}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    return new Response(`<div class="msg ai">⚠️ ${esc(data?.error || `Помилка ${res.status}`)}</div>`, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }

  if (data.enc) {
    // E2E path: ship ciphertext to the browser; client JS decrypts on beforeSwap
    const encB64 = btoa(JSON.stringify(data.enc));
    const userEnc = encRaw ? btoa(encRaw) : '';
    const html = `
      <div class="msg user" data-enc-user="${esc(userEnc)}">🔒 …</div>
      <div class="msg ai" data-enc="${esc(encB64)}">🔒 розшифровка…</div>`;
    return new Response(html, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  // plaintext fallback (E2E_ENFORCE=false)
  const d = data;
  const sources = (d.sources || [])
    .map((s: string) => `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer nofollow">${esc(s)}</a>`)
    .join('<br/>');
  const tools = (d.toolCalls || []).map((t: any) => `<code>${esc(t.name)}</code>`).join(' ');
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
