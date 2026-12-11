import { encryptText } from './crypto';

export const CHAT_KEY = 'polytech-chat-v1';

export function createChatHistory() {
  let saveRevision = 0;
  const sha256hex = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, '0')).join('');
  async function save(els: HTMLElement[], bubbleText: WeakMap<HTMLElement, string>) {
    const revision = ++saveRevision;
    try {
      const token = sessionStorage.getItem('polytech_token') || '';
      const out: string[] = [];
      for (const el of els.slice(-40)) {
        if (el.hasAttribute('data-terminated')) continue;
        if (el.dataset.enc) {
          const snapshot = document.createElement('div');
          snapshot.className = el.classList.contains('user') ? 'msg user' : 'msg ai';
          for (const key of ['enc', 'v', 'sig', 'v2ct', 'v2sec']) {
            const value = el.dataset[key];
            if (value) snapshot.dataset[key] = value;
          }
          out.push(snapshot.outerHTML);
          continue;
        }
        if (el.classList.contains('user')) {
          const t = el.textContent || '';
          if (!t) continue;
          const encB64 = btoa(JSON.stringify(await encryptText(t))); // v1: key derives from the session token
          out.push(`<div class="msg user" data-enc="${encB64}">🔒 розшифровка…</div>`);
        } else {
          const answer = bubbleText.get(el);
          if (!answer) continue;
          const encB64 = btoa(JSON.stringify(await encryptText(JSON.stringify({ answer }))));
          out.push(`<div class="msg ai" data-enc="${encB64}"></div>`);
        }
      }
      const th = await sha256hex(token);
      if (revision === saveRevision) localStorage.setItem(CHAT_KEY, JSON.stringify({ th, bubbles: out }));
    } catch { /* quota/crypto failure — history just won't survive */ }
  }

  async function restore(): Promise<HTMLElement[]> {
    const raw = localStorage.getItem(CHAT_KEY);
    if (!raw) return [];
    const { th, bubbles } = JSON.parse(raw);
    if (!Array.isArray(bubbles) || th !== await sha256hex(sessionStorage.getItem('polytech_token') || '')) {
      localStorage.removeItem(CHAT_KEY);
      return [];
    }
    return bubbles.slice(-40).flatMap((markup: unknown) => {
      if (typeof markup !== 'string') return [];
      const template = document.createElement('template');
      template.innerHTML = markup;
      const snapshot = template.content.firstElementChild as HTMLElement | null;
      if (!snapshot?.dataset?.enc || !snapshot.classList.contains('msg')) return [];
      const bubble = document.createElement('div');
      bubble.className = snapshot.classList.contains('user') ? 'msg user' : 'msg ai';
      for (const name of ['enc', 'v', 'sig', 'v2ct', 'v2sec']) {
        const value = snapshot.dataset[name];
        if (value) bubble.dataset[name] = value;
      }
      return [bubble];
    });
  }

  return { save, restore };
}
