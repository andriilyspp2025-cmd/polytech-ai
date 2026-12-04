/** Safe markdown rendering for assistant answers (used both server-side for the
 *  plaintext bubble and client-side after decrypting the E2E ciphertext).
 *  Escape HTML first, then block structure (### headers, - / 1. lists, --- hr,
 *  paragraphs) and inline (**bold**, *italic*, `code`, links). */

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export const escHtml = esc;

function mdInline(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer nofollow">${u}</a>`);
}

export function renderSafe(s: string): string {
  const lines = esc(s).split('\n');
  const out: string[] = [];
  let para: string[] = [];
  let list: { tag: 'ul' | 'ol'; items: string[] } | null = null;
  const flushPara = () => {
    if (para.length) { out.push('<p>' + para.map(mdInline).join('<br/>') + '</p>'); para = []; }
  };
  const flushList = () => {
    if (list) { out.push(`<${list.tag}>` + list.items.map((i) => `<li>${mdInline(i)}</li>`).join('') + `</${list.tag}>`); list = null; }
  };
  for (const ln of lines) {
    let m: RegExpMatchArray | null;
    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(ln)) { flushPara(); flushList(); out.push('<hr/>'); continue; }
    if ((m = ln.match(/^(#{1,4})\s+(.*)$/))) {
      flushPara(); flushList();
      const lvl = Math.min(m[1].length + 2, 6);
      out.push(`<h${lvl}>${mdInline(m[2])}</h${lvl}>`);
      continue;
    }
    if ((m = ln.match(/^\s*[-*]\s+(.*)$/))) {
      flushPara();
      if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; }
      list.items.push(m[1]);
      continue;
    }
    if ((m = ln.match(/^\s*\d+[.)]\s+(.*)$/))) {
      flushPara();
      if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; }
      list.items.push(m[1]);
      continue;
    }
    flushList();
    if (ln.trim() === '') { flushPara(); continue; }
    para.push(ln);
  }
  flushPara();
  flushList();
  return out.join('\n');
}

/** Back-compat name used by the API route. */
export const renderAnswer = renderSafe;
