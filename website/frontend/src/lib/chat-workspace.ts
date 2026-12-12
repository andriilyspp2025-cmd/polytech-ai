import type { VoiceTelemetry } from './live-voice';

export function initChatWorkspace() {
  const root = document.documentElement;
  const picker = document.querySelector<HTMLSelectElement>('#chat-theme-select')!;
  picker.value = root.dataset.siteTheme ?? 'system';
  picker.addEventListener('change', () => {
    if (picker.value === 'system') delete root.dataset.siteTheme;
    else root.dataset.siteTheme = picker.value;
    try { localStorage.setItem('polytech-color-scheme', picker.value); } catch { /* storage unavailable */ }
  });

  const history = document.querySelector<HTMLDialogElement>('#chat-history-panel')!;
  const list = document.querySelector<HTMLOListElement>('#chat-history-list')!;
  const empty = document.querySelector<HTMLElement>('#chat-history-empty')!;
  document.getElementById('chat-history-open')!.addEventListener('click', () => {
    const questions = [...document.querySelectorAll<HTMLElement>('#messages .msg.user')];
    list.replaceChildren();
    empty.hidden = questions.length > 0;
    for (const question of questions) {
      const item = document.createElement('li');
      const link = document.createElement('button');
      link.type = 'button';
      link.textContent = question.textContent?.trim().slice(0, 160) || 'Запитання';
      link.addEventListener('click', () => {
        history.close();
        question.scrollIntoView({ block: 'center' });
        question.tabIndex = -1;
        question.focus({ preventScroll: true });
      });
      item.append(link);
      list.append(item);
    }
    history.showModal();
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
