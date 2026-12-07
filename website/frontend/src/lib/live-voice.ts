import { b64, deriveKeyV2, encapsulate, fetchPqcKeys } from './pqc';

const SAMPLE_RATE = 24000;
const MAX_PENDING_FRAMES = 8;
const states = {
  connecting: 'Підключення',
  listening: 'Слухаю',
  thinking: 'Думаю',
  speaking: 'Говорю',
};
type State = keyof typeof states;
type Transcript = { role: 'user' | 'assistant'; content: string; final: boolean };
export type VoiceChatTurn = { question: string; answer: string; terminated?: boolean };
type TurnNotice = ({ state: 'pending' | 'failed' } | (VoiceChatTurn & { state: 'complete' })) & { id: string };

function frameIv(direction: number, sequence: number) {
  const iv = new DataView(new ArrayBuffer(12));
  iv.setUint32(0, direction);
  iv.setBigUint64(4, BigInt(sequence));
  return iv.buffer;
}

class LiveVoiceSession {
  private context?: AudioContext;
  private stream?: MediaStream;
  private microphone?: MediaStreamAudioSourceNode;
  private capture?: AudioWorkletNode;
  private socket?: WebSocket;
  private key?: CryptoKey;
  private timer?: number;
  private closed = false;
  private ready = false;
  private inputSequence = 0;
  private outputSequence = 0;
  private transcriptSequence = 0;
  private pendingFrames = 0;
  private input = Promise.resolve();
  private output = Promise.resolve();
  private readonly playing = new Set<AudioBufferSourceNode>();
  private nextStart = 0;
  private generation = 0;
  private playbackIdleTimer?: number;
  private finishTimer?: number;
  private pendingTurns = new Set<string>();
  private completedTurns = new Set<string>();
  private finishing = false;
  private muteRevision = 0;
  muted = false;

  constructor(
    private readonly onState: (state: State) => void,
    private readonly onEnd: (message: string) => void,
    private readonly onTranscript: (entry: Transcript) => void = () => {},
    private readonly onCaptionsUnavailable: () => void = () => {},
    private readonly onChatTurn: (turn: VoiceChatTurn) => void = () => {},
  ) {}

  async start() {
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
        this.stop('Потрібен браузер із підтримкою мікрофона та захищене з’єднання.');
        return;
      }
      this.context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
      if (this.context.sampleRate !== SAMPLE_RATE) throw new Error('Unsupported sample rate');
      await this.context.resume();
      if (this.closed) return;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (this.closed) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.stream = stream;
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => this.stop('Мікрофон недоступний.'), { once: true });
      }
      let token = sessionStorage.getItem('polytech_token');
      if (!token) {
        const response = await fetch('/api/token', { cache: 'no-store' });
        token = (await response.json()).token;
      }
      const keys = await fetchPqcKeys(true);
      if (this.closed) return;
      if (!token || !keys) {
        this.stop('Не вдалося підготувати захищену сесію. Перевірте вхід в обліковий запис.');
        return;
      }
      await this.context.audioWorklet.addModule('/live-voice-capture.js');
      if (this.closed) return;
      this.capture = new AudioWorkletNode(this.context, 'live-voice-capture', { numberOfOutputs: 0, channelCount: 1 });
      this.capture.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => this.sendAudio(data);
      this.microphone = this.context.createMediaStreamSource(stream);

      const url = new URL('/api/live-voice', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = this.socket = new WebSocket(url);
      socket.binaryType = 'arraybuffer';
      socket.onmessage = ({ data }) => {
        if (typeof data !== 'string') {
          const generation = this.generation;
          const sequence = this.outputSequence++;
          this.output = this.output.then(async () => {
            if (this.closed || this.finishing || !this.key || this.generation !== generation) return;
            const pcm = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: frameIv(2, sequence) }, this.key, data);
            if (!this.closed && !this.finishing && this.generation === generation) this.playAudio(pcm);
          }).catch(() => this.stop('Не вдалося відтворити голосову відповідь.'));
          return;
        }
        const { type, nonce, frame } = JSON.parse(data);
        switch (type) {
          case 'Challenge': {
            const { ct, secret } = encapsulate(keys.kemPk);
            void deriveKeyV2(token, secret, b64.dec(ct), 'polytech-ai/live-voice/v1/' + nonce)
              .then((key) => {
                if (this.closed) return;
                this.key = key;
                socket.send(JSON.stringify({ type: 'Start', kem: ct, chatTurns: true }));
              }).catch(() => this.stop('Не вдалося встановити захищене з’єднання.'));
            break;
          }
          case 'SettingsApplied':
            clearTimeout(this.timer);
            this.ready = true;
            this.microphone!.connect(this.capture!);
            this.onState('listening');
            break;
          case 'AgentThinking':
            this.onState('thinking');
            break;
          case 'Transcript':
          case 'ChatTurn': {
            const sequence = this.transcriptSequence++;
            this.output = this.output.then(async () => {
              if (this.closed || !this.key || typeof frame !== 'string') return;
              const encrypted = new Uint8Array(b64.dec(frame));
              const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: frameIv(3, sequence) }, this.key, encrypted);
              if (this.closed) return;
              const entry = JSON.parse(new TextDecoder().decode(plain));
              if (type === 'ChatTurn') {
                this.acceptTurn(entry);
              } else if ((entry.role === 'user' || entry.role === 'assistant') && typeof entry.content === 'string') {
                this.onTranscript(entry as Transcript);
              }
            }).catch(() => this.onCaptionsUnavailable());
            break;
          }
          case 'CaptionsUnavailable':
            this.onCaptionsUnavailable();
            break;
          case 'UserStartedSpeaking':
            this.clearPlayback();
            this.onState('listening');
            break;
          case 'AgentAudioDone': {
            const generation = this.generation;
            this.output = this.output.then(() => {
              if (this.closed || generation !== this.generation) return;
              if (!this.playing.size) {
                clearTimeout(this.playbackIdleTimer);
                this.onState('listening');
              }
            });
            break;
          }
          case 'SessionExpired':
            this.stop('Час голосової сесії вичерпано.');
            break;
          case 'Error':
            this.stop('Сервіс голосу недоступний. Спробуйте ще раз.');
            break;
        }
      };
      socket.onerror = () => this.stop('Не вдалося підключити Live-режим.');
      socket.onclose = () => this.stop('З’єднання перервано. Спробуйте ще раз.');
      this.timer = window.setTimeout(() => this.stop('Час підключення вичерпано.'), 20_000);
    } catch (error) {
      this.stop(error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'Дозвольте доступ до мікрофона в налаштуваннях браузера.'
        : 'Не вдалося запустити голосову сесію.');
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.muteRevision++;
    this.stream?.getAudioTracks().forEach((track) => { track.enabled = !muted; });
  }

  private sendAudio(pcm: ArrayBuffer) {
    if (!this.ready || this.muted || this.closed || this.pendingFrames >= MAX_PENDING_FRAMES) return;
    const revision = this.muteRevision;
    this.pendingFrames++;
    this.input = this.input.then(async () => {
      const socket = this.socket;
      if (this.closed || this.muted || this.muteRevision !== revision ||
          !this.key || socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 16_000) return;
      const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: frameIv(1, this.inputSequence) }, this.key, pcm);
      if (this.closed || this.muteRevision !== revision) return;
      socket.send(encrypted);
      this.inputSequence++;
    }).catch(() => this.stop('Не вдалося передати звук із мікрофона.')).finally(() => { this.pendingFrames--; });
  }

  private playAudio(pcm: ArrayBuffer) {
    const context = this.context!;
    clearTimeout(this.playbackIdleTimer);
    const samples = new DataView(pcm);
    const length = Math.floor(samples.byteLength / 2);
    if (!length) return;
    const buffer = context.createBuffer(1, length, SAMPLE_RATE);
    const output = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) output[i] = samples.getInt16(i * 2, true) / 32768;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    this.playing.add(source);
    source.onended = () => {
      source.disconnect();
      if (this.playing.delete(source) && !this.playing.size) {
        this.playbackIdleTimer = window.setTimeout(() => this.onState('listening'), 160);
      }
    };
    const start = this.nextStart > context.currentTime ? this.nextStart : context.currentTime + 0.05;
    source.start(start);
    this.nextStart = start + buffer.duration;
    this.onState('speaking');
  }

  private clearPlayback() {
    this.generation++;
    clearTimeout(this.playbackIdleTimer);
    for (const source of this.playing) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.playing.clear();
    this.nextStart = 0;
  }

  private acceptTurn(notice: TurnNotice) {
    if (typeof notice.id !== 'string' || this.completedTurns.has(notice.id)) return;
    if (notice.state === 'pending') {
      this.pendingTurns.add(notice.id);
    } else {
      this.pendingTurns.delete(notice.id);
      if (notice.state === 'complete' && typeof notice.question === 'string' && typeof notice.answer === 'string') {
        this.completedTurns.add(notice.id);
        this.onChatTurn(notice);
      }
    }
    if (this.finishing) this.waitForTurns();
  }

  private waitForTurns() {
    clearTimeout(this.finishTimer);
    this.finishTimer = window.setTimeout(() => {
      this.stop(this.pendingTurns.size ? 'Не вдалося дочекатися повної відповіді.' : undefined);
    }, this.pendingTurns.size ? 90_000 : 5000);
  }

  private releaseMedia() {
    this.muteRevision++;
    this.clearPlayback();
    this.stream?.getTracks().forEach((track) => track.stop());
    this.microphone?.disconnect();
    this.capture?.port.close();
    void this.context?.close().catch(() => {});
    this.stream = this.microphone = this.capture = this.context = undefined;
  }

  finish() {
    if (this.closed || this.finishing) return;
    if (!this.ready || this.socket?.readyState !== WebSocket.OPEN) return this.stop();
    this.finishing = true;
    this.ready = false;
    this.releaseMedia();
    this.socket.send(JSON.stringify({ type: 'Finish' }));
    this.waitForTurns();
  }

  stop(message = 'Голосову сесію завершено.') {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.finishTimer);
    this.releaseMedia();
    this.socket?.close();
    this.onEnd(message);
  }
}

export function initLiveVoice(onChatTurn: (turn: VoiceChatTurn) => void) {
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
    session = new LiveVoiceSession((next) => {
      if (finishing) return;
      state = next;
      showStatus();
    }, (message) => {
      if (finishing) {
        chatStatus.hidden = message === 'Голосову сесію завершено.';
        chatStatus.textContent = chatStatus.hidden ? '' : message;
      }
      session = undefined;
      finishing = false;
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
    }, showTranscript, () => { captions.hidden = false; }, onChatTurn);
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
