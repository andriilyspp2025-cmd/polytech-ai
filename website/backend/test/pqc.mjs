/**
 * Post-quantum E2E v2 test. Run with the server up (see smoke.mjs header):
 *   node test/pqc.mjs
 * Checks: /pqc/keys shape, ML-KEM-768 hybrid encrypt→decrypt round-trip via /chat (v2),
 * ML-DSA-65 signature verifies and tampering is rejected, v1 fallback still works,
 * wrong-session key cannot decrypt, off-topic decline is also signed in v2.
 */
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { createHash, hkdfSync, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const BASE = process.env.BASE || 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
};
const j = (r) => r.json().catch(() => ({}));
const b64 = (b) => Buffer.from(b).toString('base64');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
const V2_INFO = 'polytech-ai/e2e-pqc/v2';

function deriveKeyV2(token, pqSecret, kemCt) {
  const ikm = Buffer.concat([createHash('sha256').update(token, 'utf8').digest(), Buffer.from(pqSecret)]);
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.from(kemCt), V2_INFO, 32));
}
function encBlob(key, plaintext) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}
function decBlob(key, b) {
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(b.iv, 'base64'));
  d.setAuthTag(Buffer.from(b.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(b.ct, 'base64')), d.final()]).toString('utf8');
}
const canonical = (b) => [V2_INFO, b.iv, b.tag, b.ct].join('|');

// login
const login = await fetch(`${BASE}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'pqc-test@lpnu.ua' }),
}).then(j);
const token = login.sessionToken || '';
check('login @lpnu.ua', !!token);

// public PQC keys
const keys = await fetch(`${BASE}/pqc/keys`).then(j);
check('GET /pqc/keys', keys.kemAlg === 'ML-KEM-768' && keys.sigAlg === 'ML-DSA-65' && !!keys.kemPk && !!keys.sigPk, JSON.stringify(keys).slice(0, 120));

// v2 encrypted chat round-trip
async function chatV2(message) {
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(unb64(keys.kemPk));
  const ctB64 = b64(cipherText);
  const key = deriveKeyV2(token, sharedSecret, cipherText);
  const enc = encBlob(key, message);
  const res = await fetch(`${BASE}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ enc, pqc: { alg: 'ML-KEM-768', ct: ctB64 } }),
  });
  const data = await res.json();
  if (!data.enc) return { raw: data };
  const sigOk = ml_dsa65.verify(unb64(data.sig), new TextEncoder().encode(canonical(data.enc)), unb64(keys.sigPk));
  const tamperedOk = ml_dsa65.verify(unb64(data.sig), new TextEncoder().encode(canonical({ ...data.enc, ct: data.enc.ct.slice(0, -4) + 'AAAA' })), unb64(keys.sigPk));
  const plain = decBlob(key, data.enc);
  return { sigOk, tamperedOk, plain: JSON.parse(plain) };
}

const r1 = await chatV2('Коли сесія в НУЛП?');
check('v2 chat round-trip (decrypt ok)', !!r1.plain?.answer, JSON.stringify(r1.raw || r1.plain).slice(0, 120));
check('v2 response ML-DSA-65 signature verifies', r1.sigOk === true);
check('tampered ciphertext fails signature', r1.tamperedOk === false);

const r2 = await chatV2('Як готувати гречку?');
check('v2 off-topic decline is signed too', r2.sigOk === true && /поза моєю сферою/.test(r2.plain?.answer || ''), (r2.plain?.answer || '').slice(0, 80));

// wrong session token must not decrypt (derive with another token)
{
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(unb64(keys.kemPk));
  const key = deriveKeyV2('wrong-token', sharedSecret, cipherText);
  const enc = encBlob(key, 'test');
  const res = await fetch(`${BASE}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ enc, pqc: { alg: 'ML-KEM-768', ct: b64(cipherText) } }),
  });
  check('v2 with wrong key material -> 400', res.status === 400, `got ${res.status}`);
}

// v1 fallback still works
{
  const key = Buffer.from(hkdfSync('sha256', token, 'polytech-ai-e2e', 'polytech-ai/e2e/v1', 32));
  const enc = encBlob(key, 'привіт, це v1 запит про розклад');
  const res = await fetch(`${BASE}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ enc }),
  });
  const data = await res.json();
  const plain = data.enc ? decBlob(key, data.enc) : JSON.stringify(data);
  check('v1 encrypted chat still accepted', res.ok && !!data.enc && JSON.parse(plain).answer, `status ${res.status}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
