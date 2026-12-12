import { b64, deriveKeyV2, encapsulate, fetchPqcKeys } from './pqc';

const SAMPLE_RATE = 24000;
const MAX_PENDING_FRAMES = 8;
type State = 'connecting' | 'listening' | 'thinking' | 'speaking';
export type VoiceState = State | 'idle';
export type VoiceTelemetry = { state: VoiceState; amplitude: number; setupMs?: number };

function amplitude(samples: Int16Array | Float32Array, scale: number) {
  let squares = 0;
  for (let i = 0; i < samples.length; i += 8) squares += (samples[i] / scale) ** 2;
  return Math.min(1, Math.sqrt(squares / Math.max(1, Math.ceil(samples.length / 8))) * 3);
}
export type Transcript = { role: 'user' | 'assistant'; content: string; final: boolean };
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
  paused = false;
  private interrupted = false;

  constructor(
    private readonly onState: (state: State) => void,
    private readonly onEnd: (message: string) => void,
    private readonly onTranscript: (entry: Transcript) => void = () => {},
    private readonly onCaptionsUnavailable: () => void = () => {},
    private readonly onChatTurn: (turn: VoiceChatTurn) => void = () => {},
    private readonly onLevel: (level: number, source: 'mic' | 'output') => void = () => {},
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
      this.capture.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        this.onLevel(this.muted ? 0 : amplitude(new Int16Array(data), 32768), 'mic');
        this.sendAudio(data);
      };
      this.microphone = this.context.createMediaStreamSource(stream);

      const url = new URL('/api/live-voice', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = this.socket = new WebSocket(url);
      socket.binaryType = 'arraybuffer';
      socket.onmessage = ({ data }) => {
        if (typeof data !== 'string') {
          const generation = this.generation;
          const sequence = this.outputSequence++;
          if (this.interrupted) return;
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
            this.interrupted = false;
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
            this.interrupted = false;
            this.clearPlayback();
            this.onState('listening');
            break;
          case 'AgentAudioDone': {
            this.interrupted = false;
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

  interrupt() {
    this.interrupted = true;
    this.clearPlayback();
    this.setMuted(false);
    this.onState('listening');
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    this.setMuted(this.muted);
    const operation = paused ? this.context?.suspend() : this.context?.resume();
    void operation?.catch(() => {
      if (!this.closed && !this.finishing) this.stop('Не вдалося змінити стан аудіо. Запустіть розмову знову.');
    });
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.muteRevision++;
    this.stream?.getAudioTracks().forEach((track) => { track.enabled = !muted && !this.paused; });
  }

  private sendAudio(pcm: ArrayBuffer) {
    if (!this.ready || this.muted || this.paused || this.closed || this.pendingFrames >= MAX_PENDING_FRAMES) return;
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
    this.onLevel(amplitude(output, 1), 'output');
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
export { LiveVoiceSession };
