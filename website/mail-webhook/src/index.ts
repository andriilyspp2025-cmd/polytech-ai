/**
 * Polytech AI — OTP mail webhook.
 *
 * Receives POST {to, subject, text, code} from the polytech-ai-api worker
 * (MAIL_WEBHOOK_URL) and sends the mail via Brevo (free tier: 300 emails/day,
 * single verified sender address, no domain DNS needed).
 *
 * Secrets (wrangler secret put --name polytech-ai-mail):
 *   BREVO_API_KEY   - xkeysib-... from https://app.brevo.com/settings/keys/api
 *   MAIL_FROM       - the sender address verified in Brevo (e.g. you@gmail.com)
 *   WEBHOOK_TOKEN   - optional; if set, the API worker must send
 *                     Authorization: Bearer <token>
 */

interface Env {
  BREVO_API_KEY?: string;
  MAIL_FROM?: string;
  WEBHOOK_TOKEN?: string;
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
};

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST') return new Response('method not allowed', { status: 405, headers: cors });
    if (env.WEBHOOK_TOKEN && req.headers.get('authorization') !== `Bearer ${env.WEBHOOK_TOKEN}`) {
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    if (!env.BREVO_API_KEY || !env.MAIL_FROM) {
      return new Response(JSON.stringify({ error: 'mail not configured (BREVO_API_KEY/MAIL_FROM)' }), { status: 503, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    let body: any;
    try { body = await req.json(); } catch { return new Response(JSON.stringify({ error: 'bad json' }), { status: 400, headers: cors }); }
    const to = String(body.to || '');
    if (!/^[^@\s]+@lpnu\.ua$/i.test(to)) {
      return new Response(JSON.stringify({ error: 'recipient must be @lpnu.ua' }), { status: 400, headers: cors });
    }
    const subject = String(body.subject || 'Polytech AI — код підтвердження');
    const text = String(body.text || `Ваш код підтвердження: ${body.code ?? ''}\n\nКод дійсний 10 хвилин. Якщо ви не запитували код — проігноруйте лист.`);
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: env.MAIL_FROM, name: 'Polytech AI' },
        to: [{ email: to }],
        subject,
        textContent: text,
      }),
    }).catch(() => null);
    if (!r) return new Response(JSON.stringify({ sent: false, error: 'brevo network error' }), { status: 502, headers: { ...cors, 'Content-Type': 'application/json' } });
    const errText = r.ok ? '' : (await r.text().catch(() => '')).slice(0, 200);
    return new Response(JSON.stringify({ sent: r.ok, ...(r.ok ? {} : { status: r.status, error: errText }) }), {
      status: r.ok ? 200 : 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
    });
  },
};
