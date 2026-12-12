import type { VoiceTelemetry, VoiceState } from './live-voice';

const names: Record<VoiceState, string> = {
  idle: 'Вимкнено', connecting: 'Підключення', listening: 'Слухаю', thinking: 'Думаю', speaking: 'Говорю',
};

export function initChatConcepts() {
  const shell = document.querySelector<HTMLElement>('#chat-workspace')!;
  const switchers = [...shell.querySelectorAll<HTMLButtonElement>('[data-concept-select]')];
  const palette = document.querySelector<HTMLDialogElement>('#concept-palette')!;
  const history = document.querySelector<HTMLDialogElement>('#concept-history')!;
  const search = document.querySelector<HTMLInputElement>('#concept-search')!;
  const input = document.querySelector<HTMLTextAreaElement>('#msg-input')!;
  const messages = document.querySelector<HTMLElement>('#messages')!;
  const query = new URL(location.href).searchParams.get('theme');
  const syncTheme = (value: string | null, write: boolean) => {
    const concept = value && /^[123]$/.test(value) ? value : '1';
    shell.dataset.concept = concept;
    for (const button of switchers) button.setAttribute('aria-pressed', String(button.dataset.conceptSelect === concept));
    if (write) {
      try { localStorage.setItem('polytech-concept', concept); } catch { /* storage unavailable */ }
      const url = new URL(location.href);
      url.searchParams.set('theme', concept);
      window.history.replaceState(window.history.state, '', url);
    }
  };
  let stored: string | null = null;
  try { stored = localStorage.getItem('polytech-concept'); } catch { /* storage unavailable */ }
  syncTheme(query && /^[123]$/.test(query) ? query : stored, Boolean(query));
  switchers.forEach(button => button.addEventListener('click', () => syncTheme(button.dataset.conceptSelect!, true)));

  function openPanel(panel: HTMLDialogElement) {
    if (panel.open) return;
    if (panel === palette) {
      search.value = '';
      search.dispatchEvent(new Event('input'));
    }
    panel.showModal();
  }

  shell.querySelectorAll<HTMLButtonElement>('[data-open-panel]').forEach(button => {
    button.addEventListener('click', () => openPanel(document.querySelector<HTMLDialogElement>('#' + button.dataset.openPanel)!));
  });
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' &&
        shell.dataset.concept === '2' && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      openPanel(palette);
    }
  });
  search.addEventListener('input', () => {
    const value = search.value.trim().toLocaleLowerCase('uk');
    let visible = 0;
    for (const row of palette.querySelectorAll('li')) {
      row.hidden = !row.textContent?.toLocaleLowerCase('uk').includes(value);
      visible += Number(!row.hidden);
    }
    palette.querySelector<HTMLElement>('#concept-search-empty')!.hidden = visible !== 0;
  });
  search.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    palette.querySelector<HTMLButtonElement>('li:not([hidden]) button')?.click();
  });

  function showHistory() {
    const list = document.querySelector<HTMLOListElement>('#concept-history-list')!;
    const questions = [...messages.querySelectorAll<HTMLElement>('.msg.user')];
    list.replaceChildren();
    for (const question of questions) {
      const row = document.createElement('li');
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.textContent = question.textContent?.trim().slice(0, 160) || 'Запитання';
      jump.addEventListener('click', () => {
        history.close();
        question.scrollIntoView({ block: 'start' });
        question.tabIndex = -1;
        question.focus({ preventScroll: true });
      });
      row.append(jump);
      list.append(row);
    }
    document.querySelector<HTMLElement>('#concept-history-empty')!.hidden = questions.length > 0;
    openPanel(history);
  }

  for (const button of shell.querySelectorAll<HTMLButtonElement>('[data-chat-action]')) {
    button.addEventListener('click', () => {
      button.closest('dialog')?.close();
      const details = button.closest('details');
      if (details) details.open = false;
      switch (button.dataset.chatAction) {
        case 'schedule':
          input.value = 'Де знайти актуальний розклад занять?';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.focus();
          break;
        case 'pdf':
          document.querySelector<HTMLButtonElement>('#attach-btn')!.click();
          break;
        case 'voice':
          document.querySelector<HTMLButtonElement>('#live-voice-toggle')!.click();
          break;
        case 'history':
          showHistory();
          break;
      }
    });
  }

  const latency = shell.querySelector<HTMLElement>('[data-voice-latency]')!;
  const voiceLabels = [...shell.querySelectorAll<HTMLElement>('[data-voice-status]')];
  const voiceDialog = document.querySelector<HTMLElement>('#live-voice')!;
  const activity = shell.querySelector<HTMLElement>('[data-chat-status]')!;
  let lastState: VoiceState = 'idle';
  let lastLatency: number | undefined;
  let frame = 0;
  let latest: VoiceTelemetry;
  let countFrame = 0;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  function renderVoice() {
    frame = 0;
    const { state, amplitude, setupMs } = latest;
    shell.style.setProperty('--voice-signal', String(amplitude));
    voiceDialog.style.setProperty('--voice-signal', String(amplitude));
    if (lastState !== state) {
      shell.dataset.voiceState = state;
      for (const label of voiceLabels) {
        label.textContent = state === 'idle' && label.closest('.voice-stage') ? 'Почати розмову' : names[state];
      }
      lastState = state;
    }
    if (setupMs !== lastLatency) {
      lastLatency = setupMs;
      cancelAnimationFrame(countFrame);
      if (setupMs === undefined) latency.textContent = '—';
      else if (reducedMotion.matches) latency.textContent = setupMs + ' мс';
      else {
        const start = performance.now();
        const count = (now: number) => {
          const progress = Math.min(1, (now - start) / 360);
          latency.textContent = Math.round(setupMs * progress) + ' мс';
          if (progress < 1) countFrame = requestAnimationFrame(count);
        };
        countFrame = requestAnimationFrame(count);
      }
    }
  }
  window.addEventListener('voice-telemetry', event => {
    latest = (event as CustomEvent<VoiceTelemetry>).detail;
    if (!frame) frame = requestAnimationFrame(renderVoice);
  });
  window.addEventListener('chat-activity', event => {
    activity.textContent = (event as CustomEvent<string>).detail || 'Готово';
  });
}
