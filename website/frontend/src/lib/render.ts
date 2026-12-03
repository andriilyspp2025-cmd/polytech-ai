/** Minimal safe HTML rendering for assistant answers: escape, linkify URLs, keep line breaks. */
export function renderAnswer(text: string): string {
  const esc = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const linked = esc.replace(
    /(https?:\/\/[^\s<]+)/g,
    (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer nofollow">${u}</a>`,
  );
  return linked.replace(/\n/g, '<br/>');
}

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
