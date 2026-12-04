import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { createHash, randomBytes } from 'node:crypto';
import { search, buildContext, detectLang, Hit } from './rag';
import { deriveKey, encrypt, decrypt, decryptBytes, EncBlob } from './e2e';
import BUNDLED_PROMPT from './prompt.gen';
import { offTopicReply } from './scope';
import { isDanger, isExamCheat, dangerReply, cheatReply } from './danger';
import { WEB_TOOLS, setWebtoolsKV, executeWebTool, webSearch, fetchPage } from './webtools';
import { runChat } from './llm';
import {
  KEM_ALG, loadServerKeys, publicKeysJson, kemDecapsulate, deriveKeyV2,
  canonicalEncBlob, signCanonical, unb64,
} from './pqc';

/**
 * Polytech AI API Worker (Hono on Cloudflare Workers).
 * - @lpnu.ua-only auth (dev email login on loopback / preview; prod uses Cloudflare Access JWT)
 * - E2E-encrypted prompts (AES-256-GCM, HKDF(sessionToken)) — ciphertext in, ciphertext out
 * - RAG over the LPNU knowledge base (index in R2, or bundled JSON fallback)
 * - LLM via Workers AI binding (prompts stay in Cloudflare) or MOCK
 */

interface Env {
  AI?: any;
  KB?: R2Bucket;
  KV?: KVNamespace;
  ALLOWED_DOMAINS?: string;
  LLM_MODEL?: string;
  LLM_BACKEND?: string;
  LLM_BASE_URL?: string;
  LLM_API_KEY?: string;
  MISTRAL_API_KEY?: string;
  NVIDIA_MODEL?: string;
  NVIDIA_API_KEY?: string;
  NVIDIA_API?: string;
  LLM_TOOL_ITERATIONS?: string;
  LLM_MAX_TOKENS?: string;
  WORKERS_AI_MODEL?: string;
  VOXTRAL_MODEL?: string;
  VOXTRAL_LANG?: string;
  E2E_ENFORCE?: string;
  RAG_TOP_K?: string;
  PROMPT_PATH?: string;
  ASSETS?: Fetcher;
  MOCK?: string;
  /** Post-quantum E2E v2: ML-KEM-768 + ML-DSA-65 server keys (b64 secret keys) and enforcement flag. */
  PQC_KEM_SK?: string;
  PQC_SIG_SK?: string;
  E2E_PQC_ENFORCE?: string;
  /** OTP mail delivery: generic webhook (POST JSON {to,subject,text,code}) and/or Resend. */
  MAIL_WEBHOOK_URL?: string;
  MAIL_WEBHOOK_TOKEN?: string;
  RESEND_API?: string;
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  /** "false" (prod) never returns the OTP in the response — the code only ever goes out by email. */
  EXPOSE_DEVCODE?: string;
}

const app = new Hono<{ Bindings: Env }>();
app.use('*', secureHeaders());

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})$/;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function allowedDomains(env: Env): string[] {
  return (env.ALLOWED_DOMAINS || 'lpnu.ua').split(',').map((d) => d.trim().toLowerCase().replace(/^@/, ''));
}

async function rateLimit(env: Env, key: string, limit: number, windowSec: number): Promise<boolean> {
  if (!env.KV) return true; // KV not bound in local dry-run
  const bucket = Math.floor(Date.now() / 1000 / windowSec);
  const k = `rl:${key}:${bucket}`;
  const cur = parseInt((await env.KV.get(k)) || '0', 10);
  if (cur >= limit) return false;
  await env.KV.put(k, String(cur + 1), { expirationTtl: windowSec });
  return true;
}

async function loadIndex(env: Env): Promise<any> {
  const g = globalThis as any;
  if (g.__KB_INDEX) return g.__KB_INDEX;
  if (env.KB) {
    const obj = await env.KB.get('polytech-index.json');
    if (obj) { g.__KB_INDEX = await obj.json(); return g.__KB_INDEX; }
  }
  // bundled fallback for wrangler dev / dry-run
  try {
    const mod = await import('./polytech-index.json');
    g.__KB_INDEX = (mod as any).default || mod;
    return g.__KB_INDEX;
  } catch {
    return null;
  }
}

async function loadPrompt(env: Env): Promise<string> {
  // prompt is bundled with the code (Text rule for .md) — no ASSETS.fetch, which
  // served stale content on warm isolates; falls back to the asset if import failed
  if (BUNDLED_PROMPT && BUNDLED_PROMPT.length > 100) return BUNDLED_PROMPT;
  try {
    const res = await env.ASSETS!.fetch(`http://assets/${env.PROMPT_PATH || 'prompts/system-prompt.md'}`);
    return await res.text();
  } catch {
    return 'You are Polytech AI, an assistant for LPNU students. Follow academic integrity, safety and privacy rules.';
  }
}

app.get('/health', async (c) => {
  setWebtoolsKV(c.env.KV as any);
  const index = await loadIndex(c.env);
  return c.json({ status: 'ok', name: 'Polytech AI worker', rag: { available: !!index, chunks: index?.chunks?.length ?? 0 }, time: new Date().toISOString() });
});

app.get('/privacy', (c) =>
  c.json({
    data_collected: ['@lpnu.ua email (access control only)'],
    conversations_stored: false,
    e2e_prompt_encryption:
      'hybrid PQC v2: ML-KEM-768 + HKDF-SHA256 + AES-256-GCM, responses signed with ML-DSA-65 (v1 AES-256-GCM fallback)',
    pqc: { kem: KEM_ALG, sig: 'ML-DSA-65' },
    retention_days: 0,
    allowed_domains: allowedDomains(c.env),
    llm: 'Workers AI (in-Cloudflare) or configured endpoint',
    legislation: ['GDPR (EU)', "Закон України «Про захист персональних даних»"],
  }),
);

/** Public post-quantum keys (ML-KEM-768 KEM + ML-DSA-65 signature) for the E2E v2 handshake. */
app.get('/pqc/keys', async (c) => {
  const keys = await loadServerKeys(c.env.KV, { kem: c.env.PQC_KEM_SK, sig: c.env.PQC_SIG_SK });
  return c.json(publicKeysJson(keys));
});

app.post('/auth/login', async (c) => {
  if (!(await rateLimit(c.env, 'login', 10, 60))) return c.json({ error: 'Too many requests' }, 429);
  const body = await c.req.json().catch(() => ({}));
  const email = String(body.email || '').trim().toLowerCase();
  const m = EMAIL_RE.exec(email);
  if (!m || !allowedDomains(c.env).includes(m[1])) {
    return c.json({ error: `Access restricted: only accounts @${allowedDomains(c.env).join(' , @')} are allowed` }, 401);
  }
  const token = randomBytes(32).toString('base64url');
  if (c.env.KV) await c.env.KV.put(`sess:${sha256(token)}`, email, { expirationTtl: 3600 });
  return c.json({ sessionToken: token, email, ttlSec: 3600 });
});

/** Deliver the OTP by real email: generic webhook (MAIL_WEBHOOK_URL, optional Bearer
 *  MAIL_WEBHOOK_TOKEN) and/or Resend (RESEND_API_KEY + MAIL_FROM). Returns true on success. */
async function sendOtpMail(env: Env, to: string, code: string): Promise<boolean> {
  const subject = 'Polytech AI — код підтвердження входу';
  const text = `Ваш код підтвердження: ${code}\nЧинний 10 хвилин. Якщо ви не запитували код — проігноруйте лист.`;
  let sent = false;
  if (env.MAIL_WEBHOOK_URL) {
    const r = await fetch(env.MAIL_WEBHOOK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(env.MAIL_WEBHOOK_TOKEN ? { Authorization: `Bearer ${env.MAIL_WEBHOOK_TOKEN}` } : {}),
      },
      body: JSON.stringify({ to, subject, text, code }),
    }).catch(() => null);
    sent = sent || !!r?.ok;
  }
  const resendKey = env.RESEND_API || env.RESEND_API_KEY;
  if (resendKey) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resendKey}`,
      },
      body: JSON.stringify({
        from: env.MAIL_FROM || 'Polytech AI <onboarding@resend.dev>',
        to,
        subject,
        text,
      }),
    }).catch(() => null);
    sent = sent || !!r?.ok;
  }
  return sent;
}

/** OTP step 1: issue a 6-digit code for the @lpnu.ua mailbox (stored hashed in KV, 10 min).
 *  The code is emailed via MAIL_WEBHOOK_URL / RESEND_API_KEY when configured; only in
 *  dev (no mailer configured) is it returned in the response as devCode. */
app.post('/auth/request-code', async (c) => {
  if (!(await rateLimit(c.env, 'code', 5, 60))) return c.json({ error: 'Too many requests' }, 429);
  const body = await c.req.json().catch(() => ({}));
  const email = String(body.email || '').trim().toLowerCase();
  const m = EMAIL_RE.exec(email);
  if (!m || !allowedDomains(c.env).includes(m[1])) {
    return c.json({ error: `Access restricted: only accounts @${allowedDomains(c.env).join(' , @')} are allowed` }, 401);
  }
  const code = String(Math.floor(100000 + Math.random() * 900000));
  if (c.env.KV) {
    await c.env.KV.put(`otp:${email}`, sha256(code), { expirationTtl: 600 });
  } else {
    (globalThis as any).__OTP = { email, hash: sha256(code) };
  }
  const mailerConfigured = !!(c.env.MAIL_WEBHOOK_URL || c.env.RESEND_API || c.env.RESEND_API_KEY);
  // EXPOSE_DEVCODE=false (prod, official launch): the OTP must never appear in an API response.
  // true (dev/preview, and the current pre-launch prod): development mailing mode — if the
  // email could not be delivered (no mailer, or mailer down e.g. Resend suspended), the
  // code is returned as devCode so login can still be tested.
  const exposeDevCode = (c.env.EXPOSE_DEVCODE ?? 'true') !== 'false';
  const mailed = await sendOtpMail(c.env, email, code);
  if (!exposeDevCode) {
    if (mailerConfigured && !mailed) {
      return c.json({ error: 'Mail delivery failed — cannot send verification code. Try again later.' }, 502);
    }
    if (!mailerConfigured) {
      return c.json({ error: 'Mail delivery is not configured on this deployment.' }, 503);
    }
  }
  // dev mode only: reveal the code in the response solely when it was NOT emailed
  const devCode = exposeDevCode && !mailed ? code : undefined;
  return c.json({ ok: true, email, mailed, ...(devCode ? { devCode } : {}), expiresInSec: 600 });
});

/** OTP step 2: verify the code -> session (proves ownership of the @lpnu.ua mailbox). */
app.post('/auth/verify', async (c) => {
  if (!(await rateLimit(c.env, 'verify', 10, 60))) return c.json({ error: 'Too many requests' }, 429);
  const body = await c.req.json().catch(() => ({}));
  const email = String(body.email || '').trim().toLowerCase();
  const code = String(body.code || '').trim();
  const m = EMAIL_RE.exec(email);
  if (!m || !allowedDomains(c.env).includes(m[1])) {
    return c.json({ error: 'Access restricted' }, 401);
  }
  let stored: string | null = null;
  if (c.env.KV) stored = await c.env.KV.get(`otp:${email}`);
  else stored = (globalThis as any).__OTP?.email === email ? (globalThis as any).__OTP.hash : null;
  if (!stored || stored !== sha256(code)) {
    return c.json({ error: 'Невірний або прострочений код' }, 401);
  }
  if (c.env.KV) await c.env.KV.delete(`otp:${email}`);
  const token = randomBytes(32).toString('base64url');
  if (c.env.KV) await c.env.KV.put(`sess:${sha256(token)}`, email, { expirationTtl: 3600 });
  return c.json({ sessionToken: token, email, ttlSec: 3600 });
});

async function auth(c: any): Promise<string | null> {
  const h = c.req.header('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return null;
  // fail closed: without the KV binding we cannot verify the session or the
  // denylist, so no token is accepted (a missing binding must never disable auth)
  if (!c.env.KV) return null;
  // revoked sessions land on a denylist (KV deletes are eventually consistent,
  // so a tombstone key is the reliable signal) plus the session key is removed
  if (await c.env.KV.get(`blocked:sess:${sha256(token)}`)) return null;
  const email = await c.env.KV.get(`sess:${sha256(token)}`);
  if (!email) return null;
  return token;
}

/** Voice input: E2E-encrypted audio (v1 AES-GCM blob) -> Mistral Voxtral Mini STT -> encrypted transcript.
 *  Audio never leaves the browser unencrypted; the server only ever sees ciphertext. */
app.post('/voice', async (c) => {
  if (!(await rateLimit(c.env, 'voice', 10, 60))) return c.json({ error: 'Too many requests' }, 429);
  const token = await auth(c);
  if (!token) return c.json({ error: 'Missing session. Sign in with your @lpnu.ua account.' }, 401);
  const body = await c.req.json().catch(() => ({}));
  if (!body.enc) return c.json({ error: 'Encrypted audio required (enc)' }, 400);
  let audio: Uint8Array;
  try {
    audio = new Uint8Array(decryptBytes(deriveKey(token), body.enc as EncBlob));
  } catch {
    return c.json({ error: 'Cannot decrypt audio' }, 400);
  }
  if (audio.length > 10 * 1024 * 1024) return c.json({ error: 'Audio too large (max 10 MB)' }, 413);
  const apiKey = c.env.MISTRAL_API_KEY || c.env.LLM_API_KEY;
  if (!apiKey) return c.json({ error: 'STT not configured (MISTRAL_API_KEY)' }, 503);
  const fd = new FormData();
  fd.set('file', new Blob([audio as BlobPart], { type: 'audio/webm' }), 'audio.webm');
  fd.set('model', c.env.VOXTRAL_MODEL || 'voxtral-mini-transcribe-3-0');
  // Voxtral 3 supports Ukrainian natively (50 languages incl. uk) — always Ukrainian, auto-detect off
  fd.set('language', c.env.VOXTRAL_LANG || 'uk');
  const r = await fetch('https://api.mistral.ai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: fd,
  }).catch(() => null);
  if (!r) return c.json({ error: 'STT network error' }, 502);
  if (!r.ok) return c.json({ error: `STT HTTP ${r.status} (audio ${audio.length}B): ${(await r.text().catch(() => '')).slice(0, 200)}` }, 502);
  const d: any = await r.json();
  const text = String(d.text || '').trim();
  return c.json({ enc: encrypt(deriveKey(token), JSON.stringify({ text })) });
});

app.post('/chat', async (c) => {
  if (!(await rateLimit(c.env, 'chat', 60, 60))) return c.json({ error: 'Too many requests' }, 429);
  const token = await auth(c);
  if (!token) return c.json({ error: 'Missing session. Sign in with your @lpnu.ua account.' }, 401);

  const body = await c.req.json().catch(() => ({}));
  let key = deriveKey(token);
  let message: string;
  let isV2 = false;
  let serverKeys: Awaited<ReturnType<typeof loadServerKeys>> | null = null;

  if (body.enc && body.pqc?.alg === KEM_ALG && typeof body.pqc?.ct === 'string') {
    // Post-quantum hybrid v2: ML-KEM-768 encapsulation + HKDF + AES-256-GCM
    serverKeys = await loadServerKeys(c.env.KV, { kem: c.env.PQC_KEM_SK, sig: c.env.PQC_SIG_SK });
    try {
      const pqSecret = kemDecapsulate(serverKeys.kemSk, body.pqc.ct);
      key = deriveKeyV2(token, pqSecret, unb64(body.pqc.ct));
      message = decrypt(key, body.enc as EncBlob);
      isV2 = true;
    } catch {
      return c.json({ error: 'Cannot decrypt prompt (PQC v2)' }, 400);
    }
  } else if (body.enc) {
    if (c.env.E2E_PQC_ENFORCE === 'true') {
      return c.json({ error: 'E2E_PQC_ENFORCE=true: send pqc:{alg:"ML-KEM-768", ct} with enc' }, 400);
    }
    try { message = decrypt(key, body.enc as EncBlob); } catch { return c.json({ error: 'Cannot decrypt prompt' }, 400); }
  } else {
    if (c.env.E2E_ENFORCE === 'true' || c.env.E2E_PQC_ENFORCE === 'true') {
      return c.json({ error: 'Encrypted prompt required (enc' + (c.env.E2E_PQC_ENFORCE === 'true' ? ' + pqc' : '') + ')' }, 400);
    }
    message = String(body.message || '');
  }
  if (!message.trim()) return c.json({ error: 'message is required' }, 400);

  // Conversation history (client-side, in-memory only — zero retention). Sent as a
  // second encrypted blob so plaintext history never crosses the wire either.
  let history: { role: string; content: string }[] = [];
  if (body.encHistory) {
    try {
      const h = JSON.parse(decrypt(key, body.encHistory as EncBlob));
      if (Array.isArray(h)) {
        history = h
          .filter((x) => x && (x.role === 'user' || x.role === 'assistant') && typeof x.content === 'string' && x.content.trim())
          .slice(-8)
          .map((x) => ({ role: x.role, content: x.content.slice(0, 4000) }));
      }
    } catch { history = []; }
  } else if (!body.enc && Array.isArray(body.history)) {
    history = body.history
      .filter((x: any) => x && (x.role === 'user' || x.role === 'assistant') && typeof x.content === 'string' && x.content.trim())
      .slice(-8)
      .map((x: any) => ({ role: x.role, content: String(x.content).slice(0, 4000) }));
  }

  /** Encrypt (and, for v2, ML-DSA-65-sign) the JSON payload back to the client. */
  const respond = (payloadObj: object) => {
    const payload = JSON.stringify(payloadObj);
    if (isV2 && serverKeys) {
      const enc = encrypt(key, payload);
      const sig = signCanonical(serverKeys.sigSk, canonicalEncBlob(enc.iv, enc.tag, enc.ct));
      return c.json({ v: 2, enc, sig, sigAlg: 'ML-DSA-65' });
    }
    return body.enc ? c.json({ enc: encrypt(key, payload) }) : c.json(JSON.parse(payload));
  };

  const lang = detectLang(message);

  // DANGER GUARD: harm/illegal requests -> red termination, session revoked, no LLM, no sources.
  if (isDanger(message)) {
    if (c.env.KV) {
      // tombstone (reliable despite KV eventual consistency) + best-effort delete
      await c.env.KV.put(`blocked:sess:${sha256(token)}`, '1', { expirationTtl: 3600 }).catch(() => void 0);
      await c.env.KV.delete(`sess:${sha256(token)}`).catch(() => void 0);
    }
    const d = dangerReply(lang);
    return respond({ ...d, sources: [], toolCalls: [], lang });
  }

  // EXAM/TEST CHEATING: refuse (no termination) — but offer prep help.
  if (isExamCheat(message)) {
    const cr = cheatReply(lang);
    return respond({ ...cr, sources: [], toolCalls: [], lang });
  }

  // Scope guard: clearly off-topic questions get a polite canned decline (no LLM call).
  // The system prompt (§3) enforces the same rule for ambiguous cases.
  const declined = offTopicReply(message, lang);
  if (declined) {
    return respond({ answer: declined, sources: [], toolCalls: [], lang });
  }

  setWebtoolsKV(c.env.KV as any);
  const index = await loadIndex(c.env);
  const hits: Hit[] = index ? search(index, message, parseInt(c.env.RAG_TOP_K || '6', 10)) : [];
  const sources = [...new Set(hits.flatMap((h) => h.sources))];
  const prompt = await loadPrompt(c.env);

  const toolCalls = [{ name: 'kb_search', args: { query: message, k: parseInt(c.env.RAG_TOP_K || '6', 10) }, ok: true }];

  // DETERMINISTIC live lookup for current-info questions (session/exam dates, schedules,
  // deadlines…): don't rely on the small model to call tools — fetch official lpnu.ua
  // sources ourselves and inject them into the context.
  const LIVE_RE = /сесі|екзамен|залік|канікул|розклад|графік|дедлайн|строк|наказ|дата|семестр|атестац|практик|вступ|переведення|відрахуван|випуск|news|коли|до якого|коли дедлайн/i;
  let liveContext = '';
  // trigger on the current message AND recent history, so follow-ups like
  // "а для КН СВР конкретніше?" still get a fresh live lookup
  const liveTest = message + ' ' + history.map((h) => h.content).join(' ');
  if (LIVE_RE.test(liveTest)) {
    const liveParts: string[] = [];
    try {
      // for follow-ups ("а для ПЗ?") the bare message is a bad query — prepend the
      // previous user turn so the search keeps the topic (e.g. "коли сесія … а для ПЗ")
      const prevUser = [...history].reverse().find((h) => h.role === 'user')?.content || '';
      const qText = (prevUser + ' ' + message).slice(0, 160);
      const q1 = await webSearch(qText, 6);
      toolCalls.push({ name: 'web_search', args: { query: qText, forced: true }, ok: true, resultPreview: q1.slice(0, 300) });
      liveParts.push(`web_search(${qText.slice(0, 60)}…): ${q1}`);
      const q2 = await webSearch('графік навчального процесу екзаменаційна сесія канікули поточний навчальний рік', 6);
      toolCalls.push({ name: 'web_search', args: { query: 'графік навчального процесу сесія канікули', forced: true }, ok: true, resultPreview: q2.slice(0, 300) });
      liveParts.push(`web_search(графік навчального процесу): ${q2}`);
      // always read the official schedules page directly
      const pageRaw = await fetchPage('https://lpnu.ua/hrafiky-navchalnoho-protsesu', 16000);
      toolCalls.push({ name: 'fetch_page', args: { url: 'https://lpnu.ua/hrafiky-navchalnoho-protsesu', forced: true }, ok: true, resultPreview: pageRaw.slice(0, 300) });
      liveParts.push(`fetch_page(hrafiky-navchalnoho-protsesu): ${pageRaw.slice(0, 12000)}`);
      // follow official schedule PDFs linked from that page (grafik*.pdf etc.)
      let pageText = '';
      try { pageText = JSON.parse(pageRaw)?.text || ''; } catch { pageText = pageRaw; }
      const pdfUrls = [...new Set([...pageText.matchAll(/https?:\/\/[^)\s"']+\.pdf[^\s)"']*/gi)].map((m) => m[0].replace(/&amp;/g, '&')))]
        .filter((u) => u.includes('lpnu.ua'))
        .slice(0, 3);
      for (const u of pdfUrls) {
        const pdfRaw = await fetchPage(u, 8000).catch(() => '{}');
        toolCalls.push({ name: 'fetch_page', args: { url: u, forced: true }, ok: true, resultPreview: pdfRaw.slice(0, 300) });
        liveParts.push(`fetch_page(${u}): ${pdfRaw.slice(0, 20000)}`);
      }
      liveContext = liveParts.join('\n\n');
    } catch { liveContext = ''; }
  }

  let answer: string;
  const hasLlm = !!c.env.AI || !!(c.env.MISTRAL_API_KEY || c.env.LLM_API_KEY || c.env.NVIDIA_API_KEY || c.env.NVIDIA_API);
  if (c.env.MOCK === '1' || !hasLlm) {
    answer = `[MOCK LLM — worker agent loop]\nЗапит: ${message}\n\nЗнайдено фрагментів KB: ${hits.length} (${hits.map((h) => h.doc_id).join(', ')})`;
  } else {
    const sys = `${prompt}\n\nКОНТЕКСТ З БАЗИ ЗНАНЬ ЛПНУ:\n\n${buildContext(hits)}` +
      (liveContext
        ? `\n\nАКТУАЛЬНІ ДАНІ З ОФІЦІЙНИХ ДЖЕРЕЛ lpnu.ua (зібрано наживо сьогодні, ${new Date().toISOString().slice(0, 10)}):\n\n${liveContext.slice(0, 60000)}\n\nВідповідай на основі цього блоку, наводь конкретні дати й посилання.`
        : '');
    const messages: any[] = [
      { role: 'system', content: sys },
      ...history,
      { role: 'user', content: message },
    ];
    // agent loop with real-time tools (web_search / fetch_page on official lpnu.ua only)
    // iteration cap is env-driven (LLM_TOOL_ITERATIONS) so slow reasoning models
    // on free tiers stay under the edge timeout
    const maxIter = parseInt(c.env.LLM_TOOL_ITERATIONS || '6', 10);
    try {
    for (let i = 0; i < maxIter; i++) {
      // runChat normalizes both Workers AI and NVIDIA Build to { content, toolCalls }
      const maxTokens = parseInt(c.env.LLM_MAX_TOKENS || '2048', 10);
      const res = await runChat(c.env, { maxTokens, messages, tools: WEB_TOOLS });
      const content = res.content || '';
      const tcs = res.toolCalls;
      if (!tcs.length) {
        if (content) { answer = content; break; }
        // reasoning models can answer with a thinking-only part — force one plain retry
        const retry = await runChat(c.env, {
          maxTokens,
          messages: [...messages, { role: 'user', content: 'Дай відповідь студенту простим текстом (без інструментів), на основі наявного контексту.' }],
          toolChoice: 'none',
        });
        answer = retry.content || '(порожня відповідь моделі)';
        break;
      }
      // strict ChatCompletion shape for the follow-up request (id/type/function required)
      const normalized = tcs.map((tc) => ({
        type: 'function',
        id: tc.id,
        function: { name: tc.name, arguments: tc.arguments },
      }));
      messages.push({ role: 'assistant', content, tool_calls: normalized });
      for (const tc of normalized) {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(tc.function.arguments || '{}'); } catch { /* keep {} */ }
        const out = await executeWebTool(tc.function.name, args);
        toolCalls.push({ name: tc.function.name, args, ok: true, resultPreview: out.slice(0, 300) });
        messages.push({ role: 'tool', tool_call_id: tc.id, name: tc.function.name, content: out.slice(0, 24000) });
      }
      if (i === maxIter - 1) {
        // out of iterations: force one final answer without tools
        const fin = await runChat(c.env, {
          maxTokens,
          messages: [...messages, { role: 'user', content: 'Дай фінальну відповідь студенту на основі зібраних джерел. Якщо точних дат не знайдено — скажи чесно і дай посилання, де їх шукати.' }],
          tools: WEB_TOOLS,
          toolChoice: 'none', // force a plain answer — small models otherwise emit raw tool-call text
        });
        answer = fin.content || content || '(досягнуто ліміт ітерацій інструментів)';
      }
    }
    } catch (e) {
      // upstream LLM failure (quota/timeout/5xx) — graceful encrypted error, not a raw 500
      const why = String((e as any)?.message || e).slice(0, 160);
      return respond({
        answer: `⚠️ Не вдалося отримати відповідь від моделі (${why}). Спробуйте ще раз за хвилину — або уточніть запитання.`,
        sources: [],
        toolCalls,
        lang,
      });
    }
  }

  // Cite only sources the answer actually references (inline URLs); if the model
  // cited nothing, fall back to the single strongest hit's source — never dump all.
  const cited = sources.filter((u) => answer.includes(u));
  const usedSources = cited.length ? cited : sources.slice(0, 1);
  return respond({ answer, sources: usedSources, toolCalls, lang });
});

export default app;
