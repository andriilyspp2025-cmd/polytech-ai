import type { APIRoute } from 'astro';
import { backendLogin } from '../../lib/backend';

export const POST: APIRoute = async (Astro) => {
  const fd = await Astro.request.formData();
  const email = String(fd.get('email') || '').trim();
  const res = await backendLogin(email);
  if (!res.ok || !res.data?.sessionToken) {
    const msg = encodeURIComponent(res.data?.error || `Вхід не вдався (HTTP ${res.status})`);
    return Astro.redirect(`/login?error=${msg}`);
  }
  Astro.cookies.set('polytech_session', res.data.sessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: res.data.ttlSec || 3600,
  });
  return Astro.redirect('/chat');
};
