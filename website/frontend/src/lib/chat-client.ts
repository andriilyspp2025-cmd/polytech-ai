import { decryptTextV2, decryptTextV2Raw, encryptText, encryptTextV2, encryptTextV2Raw, type EncBlob } from './crypto';
import type { PqcKeys } from './pqc';

type Secrets = { ct: string; secret: Uint8Array };
type Update = { t: 'd'; x: string } | { t: 'err'; m: string };
type Final = { t: 'final'; answer: string; sources?: string[]; terminated?: boolean };
type SignedFrame = { enc: EncBlob; sig: string };
type StreamResult = { payload: Final; envelope: SignedFrame } | { payload: null; envelope: null };

export async function requestChat(message: string, history: readonly { role: string; content: string }[], keys: PqcKeys | null, stream = false) {
  const form = new FormData();
  form.set('message', '');
  const context = JSON.stringify(history.slice(-8));
  let envelope: Secrets | null = null;
  if (keys) {
    const sealed = await encryptTextV2(message, keys);
    envelope = { ct: sealed.pqc.ct, secret: sealed.secret };
    form.set('pqc', JSON.stringify(sealed.pqc));
    form.set('enc', JSON.stringify(sealed.enc));
    form.set('encHistory', JSON.stringify(await encryptTextV2Raw(context, envelope)));
    if (stream) form.set('stream', '1');
  } else {
    form.set('enc', JSON.stringify(await encryptText(message)));
    form.set('encHistory', JSON.stringify(await encryptText(context)));
  }
  const response = await fetch('/api/chat', { method: 'POST', body: form });
  return { response, envelope };
}

export async function readChatStream(response: Response, keys: PqcKeys | null, secrets: Secrets | null, update: (event: Update) => void): Promise<StreamResult> {
  if (!response.body || !keys || !secrets) throw new Error('Захищений потік недоступний.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: StreamResult = { payload: null, envelope: null };

  async function consume(frame: string) {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    const envelope = JSON.parse(data);
    if (!envelope.enc || !keys || !secrets) throw new Error('Отримано незашифровану відповідь.');
    const plain = envelope.sig
      ? await decryptTextV2(envelope.enc, envelope.sig, keys, secrets)
      : await decryptTextV2Raw(envelope.enc, secrets);
    const payload = JSON.parse(plain) as Final | Update;
    if (payload.t === 'final') {
      if (!envelope.sig) throw new Error('Не вдалося підтвердити підпис відповіді.');
      result = { payload, envelope };
    } else if (payload.t === 'd' || payload.t === 'err') update(payload);
  }

  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let separator: RegExpExecArray | null;
      while ((separator = /\r?\n\r?\n/.exec(buffer))) {
        await consume(buffer.slice(0, separator.index));
        buffer = buffer.slice(separator.index + separator[0].length);
      }
      if (done) break;
    }
    if (buffer.trim()) await consume(buffer);
    return result;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
