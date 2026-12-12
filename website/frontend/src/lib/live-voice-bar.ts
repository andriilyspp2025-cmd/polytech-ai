import { LiveVoiceSession, type Transcript, type VoiceChatTurn, type VoiceState, type VoiceTelemetry } from './live-voice';

const states = { connecting: 'Підключення', listening: 'Слухаю', thinking: 'Думаю', speaking: 'Говорю' };
type State = Exclude<VoiceState, 'idle'>;

export function initLiveVoice(onChatTurn: (turn: VoiceChatTurn) => void, telemetry: (value: VoiceTelemetry) => void) {
  const panel = document.querySelector<HTMLElement>('#live-voice')!;
  const toggle = document.querySelector<HTMLButtonElement>('#live-voice-toggle')!;
  const ring = document.querySelector<HTMLButtonElement>('#live-voice-ring')!;
  const mute = document.querySelector<HTMLButtonElement>('#live-voice-mute')!;
  const stop = document.querySelector<HTMLButtonElement>('#live-voice-stop')!;
  const status = document.querySelector<HTMLElement>('#live-voice-status')!;
  const messages = document.querySelector<HTMLElement>('#messages')!;
  const captions = document.querySelector<HTMLElement>('#live-voice-captions')!;
  const chatStatus = document.querySelector<HTMLElement>('#live-voice-chat-status')!;
  const form = document.querySelector<HTMLFormElement>('#chat-form')!;
  let session: LiveVoiceSession | undefined;
  let state: State = 'connecting';
  let setupStarted = 0;
  let setupMs: number | undefined;
  let finishing = false;
  const report = (state: VoiceState, amplitude = 0) => telemetry({ state, amplitude, setupMs });

  function morph(active: boolean) {
    const follow = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 100;
    const wrap = panel.parentElement!;
    const change = () => {
      form.hidden = active;
      panel.hidden = !active;
      toggle.setAttribute('aria-expanded', String(active));
      if (active || !document.querySelector('dialog[open]')) (active ? stop : toggle).focus({ preventScroll: true });
      if (follow) messages.scrollTop = messages.scrollHeight;
    };
    if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.dataset.motion === 'reduced') return change();
    wrap.style.viewTransitionName = 'command-bar';
    const transition = document.startViewTransition(change);
    void transition.finished.then(() => { wrap.style.viewTransitionName = ''; });
  }

  function showStatus() {
    const muted = !!session?.muted;
    const paused = !!session?.paused;
    const text = paused ? 'Пауза' : muted && state === 'listening' ? 'Мікрофон вимкнено' :
      states[state] + (muted ? ' · Без мікрофона' : '');
    if (status.textContent !== text) status.textContent = text;
    panel.toggleAttribute('data-paused', paused);
    mute.disabled = ring.disabled = state === 'connecting';
    panel.dataset.state = state;
    panel.toggleAttribute('data-muted', muted);
    mute.setAttribute('aria-pressed', String(muted));
    mute.title = muted ? 'Увімкнути мікрофон' : 'Вимкнути мікрофон';
    ring.title = paused ? 'Продовжити' : state === 'speaking' ? 'Перебити й говорити' : 'Пауза';
    ring.setAttribute('aria-label', ring.title);
  }

  // Drafts share the main scroll area but stay outside .msg and the encrypted snapshot.
  const greeting = document.getElementById('greet');
  const drafts: { question: HTMLElement; answer: HTMLElement }[] = [];
  function showTranscript(entry: Transcript) {
    const follow = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 100;
    let draft = drafts.at(-1);
    if (entry.role === 'user') {
      if (!draft || draft.question.dataset.final) {
        const question = document.createElement('div');
        const answer = document.createElement('div');
        question.className = 'voice-draft user';
        answer.className = 'voice-draft ai';
        answer.hidden = true;
        greeting?.remove();
        messages.append(question, answer);
        drafts.push(draft = { question, answer });
      }
      draft.question.textContent = entry.content;
      if (entry.final) draft.question.dataset.final = 'true';
    } else if (draft) {
      draft.answer.hidden = false;
      draft.answer.textContent += (draft.answer.textContent ? ' ' : '') + entry.content;
    }
    if (follow) messages.scrollTop = messages.scrollHeight;
  }
  function clearDrafts() {
    for (const d of drafts.splice(0)) { d.question.remove(); d.answer.remove(); }
  }
  toggle.addEventListener('click', () => {
    if (session || messages.hasAttribute('aria-busy')) return;
    captions.hidden = chatStatus.hidden = true;
    finishing = false;
    state = 'connecting';
    setupStarted = performance.now();
    setupMs = undefined;
    report(state);
    session = new LiveVoiceSession(next => {
      if (finishing) return;
      state = next;
      if (state === 'listening' && setupMs === undefined) setupMs = Math.round(performance.now() - setupStarted);
      report(state);
      showStatus();
    }, message => {
      const wasActive = !finishing;
      session = undefined;
      finishing = false;
      delete toggle.dataset.finishing;
      toggle.disabled = messages.hasAttribute('aria-busy');
      report('idle');
      chatStatus.hidden = message === 'Голосову сесію завершено.';
      chatStatus.textContent = chatStatus.hidden ? '' : message;
      clearDrafts();
      if (!messages.childElementCount && greeting) messages.append(greeting);
      if (wasActive) morph(false);
    }, showTranscript, () => { captions.hidden = false; }, turn => {
      const index = drafts.findIndex(d => d.question.textContent === turn.question);
      const draft = drafts.splice(Math.max(0, index), 1)[0];
      draft?.question.remove();
      draft?.answer.remove();
      onChatTurn(turn);
    }, (level, source) => {
      if (!finishing && !session?.paused && ((state === 'speaking' && source === 'output') || (state === 'listening' && source === 'mic'))) report(state, level);
    });
    showStatus();
    morph(true);
    void session.start();
  });

  function finishConversation() {
    if (!session || finishing) return;
    finishing = true;
    report('idle');
    chatStatus.textContent = 'Завершую розмову. Повна відповідь з’явиться в чаті.';
    chatStatus.hidden = false;
    toggle.dataset.finishing = 'true';
    toggle.disabled = true;
    morph(false);
    session.finish();
  }
  function toggleMic() {
    if (!session) return;
    session.setMuted(!session.muted);
    report(state);
    showStatus();
  }
  ring.addEventListener('click', () => {
    if (!session) return;
    if (state === 'speaking' && !session.paused) session.interrupt();
    else session.setPaused(!session.paused);
    report(state);
    showStatus();
  });
  mute.addEventListener('click', toggleMic);
  stop.addEventListener('click', finishConversation);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]') && (!('showPopover' in HTMLElement.prototype) || !document.querySelector(':popover-open'))) finishConversation();
  });
  window.addEventListener('pagehide', () => session?.stop());
  return () => session?.stop();
}
