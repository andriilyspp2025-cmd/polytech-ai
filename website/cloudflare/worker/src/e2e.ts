import { hkdfSync, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface EncBlob { iv: string; tag: string; ct: string }

export function deriveKey(sessionToken: string): Buffer {
  return Buffer.from(hkdfSync('sha256', sessionToken, 'polytech-ai-e2e', 'polytech-ai/e2e/v1', 32));
}
export function encrypt(key: Buffer, plaintext: string): EncBlob {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}
export function decryptBytes(key: Buffer, b: EncBlob): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(b.iv, 'base64'));
  d.setAuthTag(Buffer.from(b.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(b.ct, 'base64')), d.final()]);
}

export function decrypt(key: Buffer, b: EncBlob): string {
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(b.iv, 'base64'));
  d.setAuthTag(Buffer.from(b.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(b.ct, 'base64')), d.final()]).toString('utf8');
}
