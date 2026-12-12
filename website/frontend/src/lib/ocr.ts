import { encryptTextV2, decryptTextV2 } from './crypto';
import type { PqcKeys } from './pqc';

export async function requestOcr(file: File, keys: PqcKeys): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  const types: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
    gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', pdf: 'application/pdf',
  };
  const mime = types[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? file.type;
  const payload = JSON.stringify({ name: file.name, mime, data: btoa(binary) });
  const sealed = await encryptTextV2(payload, keys);
  const response = await fetch('/api/ocr', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enc: sealed.enc, pqc: sealed.pqc }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `OCR HTTP ${response.status}`);
  const plain = await decryptTextV2(body.enc, body.sig, keys, { ct: sealed.pqc.ct, secret: sealed.secret });
  return String(JSON.parse(plain).text ?? '');
}
