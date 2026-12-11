import { LiveVoiceSession, type Transcript, type VoiceChatTurn, type VoiceState, type VoiceTelemetry } from './live-voice';

const states = {
  connecting: 'Підключення',
  listening: 'Слухаю',
  thinking: 'Думаю',
  speaking: 'Говорю',
};
type State = Exclude<VoiceState, 'idle'>;

export function initLiveVoice(onChatTurn: (turn: VoiceChatTurn) => void, telemetry: (value: VoiceTelemetry) => void = () => {}) {
  const panel = document.querySelector<HTMLDialogElement>('#live-voice')!;
  const toggle = document.querySelector<HTMLButtonElement>('#live-voice-toggle')!;
  const start = document.querySelector<HTMLButtonElement>('#live-voice-start')!;
  const close = document.querySelector<HTMLButtonElement>('#live-voice-close')!;
  const mute = document.querySelector<HTMLButtonElement>('#live-voice-mute')!;
  const stop = document.querySelector<HTMLButtonElement>('#live-voice-stop')!;
  const status = document.querySelector<HTMLElement>('#live-voice-status')!;
  const scroll = document.querySelector<HTMLElement>('#live-voice-scroll')!;
  const turns = document.querySelector<HTMLOListElement>('#live-voice-turns')!;
  const empty = document.querySelector<HTMLElement>('#live-voice-empty')!;
  const draft = document.querySelector<HTMLElement>('#live-voice-draft')!;
  const interim = document.querySelector<HTMLElement>('#live-voice-interim')!;
  const captions = document.querySelector<HTMLElement>('#live-voice-captions')!;
  const chatStatus = document.querySelector<HTMLElement>('#live-voice-chat-status')!;
  let session: LiveVoiceSession | undefined;
  let state: State = 'connecting';
  let setupStarted = 0;
  let setupMs: number | undefined;
  const report = (state: VoiceState, amplitude = 0) => telemetry({ state, amplitude, setupMs });
  let pendingDivider = false;
  let finishing = false;

  function showStatus() {
    const text = states[state] + (session?.muted ? ' · Мікрофон вимкнено' : '');
    if (status.textContent !== text) status.textContent = text;
    mute.disabled = state === 'connecting';
    panel.dataset.state = state;
    panel.toggleAttribute('data-muted', session?.muted === true);
    const label = session?.muted ? 'Увімкнути мікрофон' : 'Вимкнути мікрофон';
    mute.querySelector('span')!.textContent = label;
    // Keep the accessible toggle name stable while its visible label offers the next action.
    mute.setAttribute('aria-label', 'Вимкнути мікрофон');
  }

  function showTranscript(entry: Transcript) {
    const follow = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 72;
    empty.hidden = true;
    if (!entry.final) {
      interim.textContent = entry.content;
      draft.hidden = false;
    } else {
      if (pendingDivider) {
        const divider = document.createElement('li');
        divider.className = 'voice-divider';
        divider.textContent = 'Нова сесія';
        turns.append(divider);
        pendingDivider = false;
      }
      if (entry.role === 'user') {
        draft.hidden = true;
        interim.textContent = '';
      }
      const turn = document.createElement('li');
      turn.className = 'voice-turn voice-turn-' + entry.role;
      const speaker = document.createElement('span');
      speaker.textContent = entry.role === 'user' ? 'Ви' : 'Polytech AI';
      const text = document.createElement('p');
      text.textContent = entry.content;
      turn.append(speaker, text);
      turns.append(turn);
    }
    if (follow) scroll.scrollTop = scroll.scrollHeight;
  }

  function startConversation() {
    if (session) return;
    pendingDivider = turns.children.length > 0;
    captions.hidden = true;
    chatStatus.hidden = true;
    finishing = false;
    state = 'connecting';
    setupStarted = performance.now();
    setupMs = undefined;
    report(state);
    session = new LiveVoiceSession((next) => {
      if (finishing) return;
      state = next;
      if (state === 'listening' && setupMs === undefined) setupMs = Math.round(performance.now() - setupStarted);
      report(state);
      showStatus();
    }, (message) => {
      if (finishing) {
        chatStatus.hidden = message === 'Голосову сесію завершено.';
        chatStatus.textContent = chatStatus.hidden ? '' : message;
      }
      session = undefined;
      finishing = false;
      report('idle');
      if (interim.textContent) {
        // Keep what arrived before ending, even if Deepgram never finalized the turn.
        showTranscript({ role: 'user', final: true, content: interim.textContent });
      }
      status.textContent = message;
      delete panel.dataset.state;
      panel.removeAttribute('data-muted');
      const wasFocused = panel.contains(document.activeElement);
      start.hidden = false;
      mute.hidden = stop.hidden = true;
      mute.setAttribute('aria-pressed', 'false');
      if (wasFocused) start.focus();
    }, showTranscript, () => { captions.hidden = false; }, onChatTurn, (level, source) => {
      if (!finishing && ((state === 'speaking' && source === 'output') || (state === 'listening' && source === 'mic'))) report(state, level);
    });
    start.hidden = true;
    mute.hidden = stop.hidden = false;
    showStatus();
    stop.focus();
    void session.start();
  }

  toggle.addEventListener('click', () => {
    if (panel.open) return;
    panel.showModal();
    toggle.setAttribute('aria-expanded', 'true');
    if (!turns.children.length && !status.textContent) startConversation();
    else scroll.focus();
  });
  start.addEventListener('click', startConversation);
  function finishConversation() {
    if (!session || finishing) return;
    finishing = true;
    report('idle');
    status.textContent = 'Завершую розмову. Повна відповідь з’явиться в чаті.';
    chatStatus.textContent = status.textContent;
    chatStatus.hidden = false;
    delete panel.dataset.state;
    mute.hidden = stop.hidden = true;
    if (panel.open) close.focus();
    session.finish();
  }
  close.addEventListener('click', () => panel.close());
  panel.addEventListener('close', () => {
    finishConversation();
    toggle.setAttribute('aria-expanded', 'false');
    toggle.focus();
  });
  mute.addEventListener('click', () => {
    if (!session) return;
    session.setMuted(!session.muted);
    mute.setAttribute('aria-pressed', String(session.muted));
    showStatus();
  });
  stop.addEventListener('click', finishConversation);
  window.addEventListener('pagehide', () => session?.stop());
  return () => session?.stop();
}
