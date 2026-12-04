/**
 * E2E encryption of prompts (browser side).
 *
 * K = HKDF-SHA256(sessionToken, info "polytech-ai/e2e/v1"), AES-256-GCM.
 * The session token lives in sessionStorage (set at login); the httpOnly cookie
 * is used only for SSR. Prompts are encrypted before leaving the browser and
 * only decrypted back in the browser — the servers in between carry ciphertext.
 * (The LLM provider necessarily sees plaintext during inference.)
 */

const INFO = new TextEncoder().encode('polytech-ai/e2e/v1');
const SALT = new TextEncoder().encode('polytech-ai-e2e');

function getToken(): string {
  const t = sessionStorage.getItem('polytech_token') || '';
  if (!t) throw new Error('no session token in sessionStorage — please re-login');
  return t;
}

async function deriveKey(): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(getToken()), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: SALT, info: INFO },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

const b64 = {
  enc: (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))),
  dec: (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer,
};

export interface EncBlob { iv: string; tag: string; ct: string }

export async function encryptText(plaintext: string): Promise<EncBlob> {
  const key = await deriveKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  // WebCrypto GCM returns ct||tag combined; split tag (last 16 bytes)
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
  const bytes = new Uint8Array(sealed);
  const ct = bytes.slice(0, bytes.length - 16);
  const tag = bytes.slice(bytes.length - 16);
  return { iv: b64.enc(iv.buffer), tag: b64.enc(tag.buffer), ct: b64.enc(ct.buffer) };
}

export async function decryptText(blob: EncBlob): Promise<string> {
  const key = await deriveKey();
  const ct = new Uint8Array(b64.dec(blob.ct));
  const tag = new Uint8Array(b64.dec(blob.tag));
  const sealed = new Uint8Array(ct.length + tag.length);
  sealed.set(ct, 0);
  sealed.set(tag, ct.length);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(b64.dec(blob.iv)) },
    key,
    sealed.buffer,
  );
  return new TextDecoder().decode(plain);
}

/* ---------- Post-quantum hybrid v2 (ML-KEM-768 + AES-256-GCM, ML-DSA-65-signed) ---------- */

import { encapsulate, deriveKeyV2, canonicalEncBlob, verifyCanonical, b64 as pb64, KEM_ALG, type PqcKeys, type PqcEnvelope } from './pqc';

export interface V2Sealed {
  enc: EncBlob;
  pqc: PqcEnvelope;
  secret: Uint8Array; // kept in memory only, needed to decrypt the signed response
}

export async function encryptTextV2(plaintext: string, keys: PqcKeys): Promise<V2Sealed> {
  const { ct, secret } = encapsulate(keys.kemPk);
  const kemCtBytes = pb64.dec(ct);
  const key = await deriveKeyV2(getToken(), secret, kemCtBytes);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
  const bytes = new Uint8Array(sealed);
  const ctBytes = bytes.slice(0, bytes.length - 16);
  const tag = bytes.slice(bytes.length - 16);
  return {
    enc: { iv: b64.enc(iv.buffer), tag: b64.enc(tag.buffer), ct: b64.enc(ctBytes.buffer) },
    pqc: { alg: KEM_ALG, ct },
    secret,
  };
}

export async function decryptTextV2(
  blob: EncBlob,
  sig: string,
  keys: PqcKeys,
  pending: { ct: string; secret: Uint8Array },
): Promise<string> {
  const data = canonicalEncBlob(blob.iv, blob.tag, blob.ct);
  if (!verifyCanonical(keys.sigPk, data, sig)) throw new Error('ML-DSA-65 signature verification failed');
  const key = await deriveKeyV2(getToken(), pending.secret, pb64.dec(pending.ct));
  const ct = new Uint8Array(b64.dec(blob.ct));
  const tag = new Uint8Array(b64.dec(blob.tag));
  const sealed = new Uint8Array(ct.length + tag.length);
  sealed.set(ct, 0);
  sealed.set(tag, ct.length);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(b64.dec(blob.iv)) }, key, sealed.buffer);
  return new TextDecoder().decode(plain);
}

export function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Inline markdown on already-escaped text: **bold**, *italic*, `code`, links. */
function mdInline(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer nofollow">${u}</a>`);
}

/** Safe markdown rendering for assistant answers: escape HTML first, then
 *  structure (### headers, - lists) and inline (**bold**, links, `code`). */
export function renderSafe(s: string): string {
  const out: string[] = [];
  let inList = false;
  for (const ln of escHtml(s).split('\n')) {
    let m: RegExpMatchArray | null;
    if ((m = ln.match(/^(#{1,4})\s+(.*)$/))) {
      if (inList) { out.push('</ul>'); inList = false; }
      const lvl = Math.min(m[1].length + 2, 6);
      out.push(`<h${lvl}>${mdInline(m[2])}</h${lvl}>`);
    } else if ((m = ln.match(/^\s*[-*]\s+(.*)$/))) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${mdInline(m[1])}</li>`);
    } else {
      if (inList) { out.push('</ul>'); inList = false; }
      out.push(mdInline(ln));
    }
  }
  if (inList) out.push('</ul>');
  return out.join('\n').replace(/\n/g, '<br/>');
}
