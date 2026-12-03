/**
 * E2E-encryption test: encrypts a prompt with HKDF(sessionToken)+AES-GCM in the
 * client role, POSTs {enc} to /chat, decrypts the answer, verifies content.
 *   node test/e2e-enc.mjs   (server up with LLM_MOCK=1, AUTH_DEV_MODE=true)
 */
import { hkdfSync, createCipheriv, createDecipheriv, randomBytes } from 'crypto';

const BASE = process.env.BASE || 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log(`  ok  ${n}`); } else { fail++; console.log(`FAIL  ${n} ${x}`); } };

const login = await fetch(`${BASE}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'student@lpnu.ua' }),
}).then((r) => r.json());
const token = login.sessionToken;
check('login', !!token);

const key = Buffer.from(hkdfSync('sha256', token, 'polytech-ai-e2e', 'polytech-ai/e2e/v1', 32));
function enc(pt) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(pt, 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}
function dec(b) {
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(b.iv, 'base64'));
  d.setAuthTag(Buffer.from(b.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(b.ct, 'base64')), d.final()]).toString('utf8');
}

const prompt = 'Які є види стипендій у ЛПНУ?';
const res = await fetch(`${BASE}/chat`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ enc: enc(prompt) }),
});
const data = await res.json();
check('POST /chat with enc -> 200', res.ok, `got ${res.status}`);
check('response is encrypted (has enc, no plaintext answer)', !!data.enc && !data.answer);
const answer = JSON.parse(dec(data.enc));
check('decrypted answer non-empty', typeof answer.answer === 'string' && answer.answer.length > 10);
check('decrypted answer has RAG sources', Array.isArray(answer.sources) && answer.sources.some((s) => s.includes('lpnu.ua')));

// tamper test: flip a byte in ct -> must fail
const bad = { ...enc(prompt) };
const raw = Buffer.from(bad.ct, 'base64'); raw[0] ^= 1;
bad.ct = raw.toString('base64');
const res2 = await fetch(`${BASE}/chat`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ enc: bad }),
});
check('tampered ciphertext rejected (400)', res2.status === 400, `got ${res2.status}`);

// wrong key (other session) must fail to decrypt the answer
const other = await fetch(`${BASE}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'other@lpnu.ua' }),
}).then((r) => r.json());
const key2 = Buffer.from(hkdfSync('sha256', other.sessionToken, 'polytech-ai-e2e', 'polytech-ai/e2e/v1', 32));
let wrongKeyFails = false;
try {
  const d2 = createDecipheriv('aes-256-gcm', key2, Buffer.from(data.enc.iv, 'base64'));
  d2.setAuthTag(Buffer.from(data.enc.tag, 'base64'));
  d2.update(Buffer.from(data.enc.ct, 'base64')); d2.final();
} catch { wrongKeyFails = true; }
check('answer not decryptable with another session key', wrongKeyFails);

// plaintext still works when E2E_ENFORCE=false
const res3 = await fetch(`${BASE}/chat`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ message: 'розклад занять' }),
});
const d3 = await res3.json();
check('plaintext path still works when not enforced', res3.ok && typeof d3.answer === 'string');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
