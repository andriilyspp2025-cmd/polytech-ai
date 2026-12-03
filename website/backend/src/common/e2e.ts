import { hkdfSync, createCipheriv, createDecipheriv, randomBytes } from 'crypto';

/**
 * E2E encryption of prompts.
 *
 * Key = HKDF-SHA256(sessionToken, info="polytech-ai/e2e/v1"). The browser holds
 * the session token (sessionStorage) and encrypts every prompt with AES-256-GCM
 * before sending; the backend derives the same key from the Bearer token,
 * decrypts ONLY in memory to run the agent, and re-encrypts the answer.
 * Plaintext is never logged and never persisted; when history saving is enabled,
 * only ciphertext is stored (encrypted under the session key — readable only
 * by a client holding that session token).
 *
 * Honest boundary: the LLM provider necessarily sees plaintext during inference.
 */

export interface EncBlob {
  iv: string;   // base64
  tag: string;  // base64 (GCM auth tag)
  ct: string;   // base64 ciphertext
}

export function deriveKey(sessionToken: string): Buffer {
  return Buffer.from(hkdfSync('sha256', sessionToken, 'polytech-ai-e2e', 'polytech-ai/e2e/v1', 32));
}

export function encrypt(key: Buffer, plaintext: string): EncBlob {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}

export function decrypt(key: Buffer, blob: EncBlob): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(blob.ct, 'base64')), decipher.final()]).toString('utf8');
}

/** At-rest marker for encrypted message rows. */
export function toStored(blob: EncBlob): string {
  return `enc:v1:${blob.iv}:${blob.tag}:${blob.ct}`;
}

export function fromStored(s: string): EncBlob | null {
  const p = s.split(':');
  if (p.length !== 5 || p[0] !== 'enc' || p[1] !== 'v1') return null;
  return { iv: p[2], tag: p[3], ct: p[4] };
}
