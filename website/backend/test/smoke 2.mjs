/**
 * Smoke test for the backend. Run with the server up:
 *   LLM_MOCK=1 AUTH_DEV_MODE=true DB_HOST=/tmp ... npm run start  &
 *   node test/smoke.mjs
 * Checks: health, non-@lpnu.ua rejected, @lpnu.ua login, chat without token 401,
 * chat with token (mock agent + RAG sources), privacy posture, GDPR delete.
 */
const BASE = process.env.BASE || 'http://localhost:3000';
let pass = 0, fail = 0;

function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
}

const j = (r) => r.json().catch(() => ({}));

const health = await fetch(`${BASE}/health`).then(j);
check('GET /health', health.status === 'ok' && health.rag?.chunks > 0, JSON.stringify(health).slice(0, 120));

const bad = await fetch(`${BASE}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'spy@gmail.com' }),
});
check('login @gmail.com rejected (401/403)', bad.status === 401 || bad.status === 403, `got ${bad.status}`);

const login = await fetch(`${BASE}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'student@lpnu.ua' }),
});
const loginData = await j(login);
check('login @lpnu.ua ok', login.ok && !!loginData.sessionToken, `got ${login.status}`);
const token = loginData.sessionToken || '';

const noAuth = await fetch(`${BASE}/chat`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ message: 'hi' }),
});
check('POST /chat without token -> 401', noAuth.status === 401, `got ${noAuth.status}`);

const chat = await fetch(`${BASE}/chat`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ message: 'Як подивитися розклад занять і скільки відсотків ECTS займають вибіркові?' }),
});
const chatData = await j(chat);
check('POST /chat with token -> 200 + answer', chat.ok && typeof chatData.answer === 'string' && chatData.answer.length > 10,
  `got ${chat.status} ${JSON.stringify(chatData).slice(0, 120)}`);
check('chat returns RAG sources', Array.isArray(chatData.sources) && chatData.sources.some((s) => s.includes('lpnu.ua')),
  JSON.stringify(chatData.sources || []).slice(0, 120));
check('agent used kb_search tool', (chatData.toolCalls || []).some((t) => t.name === 'kb_search'));

const priv = await fetch(`${BASE}/privacy`).then(j);
check('GET /privacy posture', priv.retention_days === 0 && priv.allowed_domains?.includes('lpnu.ua'));

const del = await fetch(`${BASE}/auth/me`, {
  method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
});
check('DELETE /auth/me (GDPR erasure)', del.ok || del.status === 204, `got ${del.status}`);

const after = await fetch(`${BASE}/chat`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ message: 'hi' }),
});
check('token invalid after erasure', after.status === 401, `got ${after.status}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
