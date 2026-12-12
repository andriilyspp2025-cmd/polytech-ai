import type { VoiceTelemetry } from './live-voice';

export function initChatWorkspace(titles: () => Promise<string[]>, select: (index?: number) => void) {
  const history = document.querySelector<HTMLDialogElement>('#chat-history-panel')!;
  const list = document.querySelector<HTMLOListElement>('#chat-history-list')!;
  const empty = document.querySelector<HTMLElement>('#chat-history-empty')!;
  document.querySelectorAll('[data-new-chat]').forEach(btn => btn.addEventListener('click', () => {
    history.close();
    select();
  }));
  document.getElementById('chat-history-open')!.addEventListener('click', async () => {
    list.replaceChildren();
    const current = document.querySelector<HTMLElement>('#messages .msg.user');
    const add = (title: string, index?: number) => {
      const item = document.createElement('li');
      const link = document.createElement('button');
      link.type = 'button';
      link.textContent = title;
      if (index === undefined) link.setAttribute('aria-current', 'true');
      link.addEventListener('click', () => {
        history.close();
        if (index !== undefined) select(index);
        else current?.scrollIntoView({ block: 'center' });
      });
      item.append(link);
      list.append(item);
    };
    if (current) add(current.textContent?.trim().slice(0, 120) || 'Поточний чат');
    empty.hidden = true;
    history.showModal();
    (await titles()).forEach(add);
    empty.hidden = !!list.childElementCount;
  });
  history.addEventListener('click', (event) => {
    if (event.target !== history) return;
    const bounds = history.getBoundingClientRect();
    if (event.clientX >= bounds.right || event.clientX < bounds.left ||
        event.clientY >= bounds.bottom || event.clientY < bounds.top) history.close();
  });

  const scene = document.querySelector<HTMLElement>('.voice-scene')!;
  let frame = 0;
  let level = 0;
  return ({ amplitude }: VoiceTelemetry) => {
    level = amplitude;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      scene.style.setProperty('--voice-amplitude', String(level));
    });
  };
}
