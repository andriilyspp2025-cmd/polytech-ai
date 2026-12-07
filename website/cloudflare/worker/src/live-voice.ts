import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { deriveKeyV2, kemDecapsulate, unb64, type ServerKeys } from './pqc';
import { liveTurnsFor, type LiveTurns } from './live-turns';

const SAMPLE_RATE = 24000;
const SESSION_MS = 15 * 60_000;
const MAX_PCM_BYTES = SAMPLE_RATE * 2 / 10;
const AGENT_URL = 'https://agent.deepgram.com/v1/agent/converse';
const CAPTIONS_URL = 'https://api.deepgram.com/v1/listen?' + new URLSearchParams({
  model: 'nova-3', language: 'uk', encoding: 'linear16',
  sample_rate: String(SAMPLE_RATE), interim_results: 'true', mip_opt_out: 'true',
});
export const VOICE_INSTRUCTIONS =
  'Ти спілкуєшся голосом у реальному часі. Відповідай коротко, природно, розмовною українською, без маркдауну, списків, емодзі та спецсимволів. ' +
  'Пиши числа і дати словами. Називай джерела словами й не зачитуй вебадреси. Ці правила формату мають перевагу над правилами оформлення текстового чату.';

export interface VoiceEnv {
  DEEPGRAM_API_KEY?: string;
  DEEPGRAM_THINK_URL?: string;
  DEEPGRAM_TTS_MODEL?: string;
}

export function voiceConfig(env: VoiceEnv) {
  if (!env.DEEPGRAM_API_KEY || !env.DEEPGRAM_THINK_URL) return null;
  try {
    const url = new URL(env.DEEPGRAM_THINK_URL);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/voice/live/think') return null;
    return {
      apiKey: env.DEEPGRAM_API_KEY,
      thinkUrl: url.href,
      ttsModel: env.DEEPGRAM_TTS_MODEL || 'flux-solomiya-uk',
    };
  } catch {
    return null;
  }
}

function signTicket(apiKey: string, payload: string) {
  return createHmac('sha256', apiKey).update('polytech-ai/deepgram-think/v1:').update(payload).digest();
}

export function voiceTicketSession(apiKey: string, header: string) {
  const match = /^Bearer (([a-f0-9]{64})\.(\d{13})\.[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(header);
  if (!match || Number(match[3]) <= Date.now()) return null;
  return timingSafeEqual(signTicket(apiKey, match[1]), Buffer.from(match[4], 'hex'))
    ? { hash: match[2], nonce: match[1].split('.')[2] }
    : null;
}

export function deepgramSettings(voice: NonNullable<ReturnType<typeof voiceConfig>>, prompt: string, ticket: string) {
  return {
    type: 'Settings',
    mip_opt_out: true,
    audio: {
      input: { encoding: 'linear16', sample_rate: SAMPLE_RATE },
      output: { encoding: 'linear16', sample_rate: SAMPLE_RATE, container: 'none' },
    },
    agent: {
      language: 'uk',
      listen: { provider: { type: 'deepgram', version: 'v1', model: 'nova-3', language: 'uk' } },
      think: {
        provider: { type: 'open_ai', model: 'polytech-ai' },
        endpoint: { url: voice.thinkUrl, headers: { authorization: 'Bearer ' + ticket } },
        prompt: prompt + '\n\n' + VOICE_INSTRUCTIONS,
      },
      speak: { provider: { type: 'deepgram', version: 'v2', model: voice.ttsModel } },
    },
  };
}

// The challenge binds the key to this socket. Direction and sequence form
// disjoint, ordered GCM nonces for microphone and playback under that key.
function frameIv(direction: number, sequence: number) {
  const iv = Buffer.alloc(12);
  iv.writeUInt32BE(direction, 0);
  iv.writeBigUInt64BE(BigInt(sequence), 4);
  return iv;
}

export function openLiveVoice(
  voice: NonNullable<ReturnType<typeof voiceConfig>>,
  token: string,
  sessionHash: string,
  keys: ServerKeys,
  prompt: string,
  turns?: DurableObjectNamespace<LiveTurns>,
) {
  const [browser, proxy] = Object.values(new WebSocketPair());
  const challenge = randomBytes(16).toString('hex');
  const expiry = Date.now() + SESSION_MS;
  const payload = [sessionHash, expiry, challenge].join('.');
  const ticket = payload + '.' + signTicket(voice.apiKey, payload).toString('hex');
  const controller = new AbortController();
  const captionController = new AbortController();
  let upstream: WebSocket | undefined;
  let captions: WebSocket | undefined;
  let turnSocket: WebSocket | undefined;
  let key: Buffer | undefined;
  let inputSequence = 0;
  let outputSequence = 0;
  let transcriptSequence = 0;
  let started = false;
  let ready = false;
  let closed = false;
  let finishing = false;
  let lastAudio = 0;
  let captionBuffer: Buffer[] | undefined = [];
  let captionPrefix = '';
  let captionTurn = true;
  let captionFailed = false;

  function notify(type: string) {
    if (proxy.readyState === WebSocket.OPEN) proxy.send(JSON.stringify({ type }));
  }

  function sendText(type: 'Transcript' | 'ChatTurn', content: string) {
    if (!key || closed || proxy.readyState !== WebSocket.OPEN) return;
    const cipher = createCipheriv('aes-256-gcm', key, frameIv(3, transcriptSequence++));
    const frame = Buffer.concat([cipher.update(content, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    proxy.send(JSON.stringify({ type, frame: frame.toString('base64') }));
  }

  function sendTranscript(role: 'user' | 'assistant', content: string, final: boolean) {
    sendText('Transcript', JSON.stringify({ role, content: content.slice(0, 6000), final }));
  }

  function finish(code: number, error?: string) {
    if (closed) return;
    closed = true;
    clearTimeout(connectTimer);
    clearTimeout(sessionTimer);
    clearInterval(keepAlive);
    if (error) notify(error);
    if (proxy.readyState === WebSocket.OPEN) proxy.close(code);
    if (upstream?.readyState === WebSocket.OPEN) upstream.close(1000);
    if (captions?.readyState === WebSocket.OPEN) captions.close(1000);
    if (turnSocket?.readyState === WebSocket.OPEN) turnSocket.close(1000);
    if (!captions) captionController.abort();
    captionBuffer = undefined;
    if (!upstream) controller.abort();
  }

  const connectTimer = setTimeout(() => finish(1011, 'Error'), 15_000);
  const sessionTimer = setTimeout(() => finish(1000, 'SessionExpired'), SESSION_MS);
  const keepAlive = setInterval(() => {
    if (!ready || Date.now() - lastAudio < 4000) return;
    const keep = JSON.stringify({ type: 'KeepAlive' });
    if (upstream?.readyState === WebSocket.OPEN) upstream.send(keep);
    sendToCaptions(keep);
  }, 5000);

  function disableCaptions() {
    if (closed || captionFailed) return;
    captionFailed = true;
    captionBuffer = undefined;
    if (captions?.readyState === WebSocket.OPEN) captions.close(1000);
    notify('CaptionsUnavailable');
  }

  function sendToCaptions(data: string | Buffer) {
    if (captions?.readyState !== WebSocket.OPEN) return;
    try {
      captions.send(data);
    } catch {
      disableCaptions();
    }
  }

  async function connectCaptions() {
    const timeout = setTimeout(() => captionController.abort(), 10_000);
    try {
      const response = await fetch(CAPTIONS_URL, {
        headers: { Upgrade: 'websocket', Authorization: 'Token ' + voice.apiKey },
        redirect: 'manual',
        signal: captionController.signal,
      });
      captions = response.webSocket ?? undefined;
      if (!captions) {
        await response.body?.cancel();
        disableCaptions();
        return;
      }
      captions.accept();
      if (closed) {
        captions.close(1000);
        return;
      }
      captions.addEventListener('close', disableCaptions);
      captions.addEventListener('error', disableCaptions);
      captions.addEventListener('message', ({ data }) => {
        if (typeof data !== 'string' || closed || !captionTurn) return;
        let result;
        try { result = JSON.parse(data); } catch { return; }
        const text = result.channel?.alternatives?.[0]?.transcript;
        if (result.type !== 'Results' || typeof text !== 'string' || !text.trim()) return;
        const combined = (captionPrefix + ' ' + text.trim()).trim().slice(-6000);
        if (result.is_final) captionPrefix = combined;
        sendTranscript('user', combined, false);
      });
      for (const frame of captionBuffer || []) sendToCaptions(frame);
      captionBuffer = undefined;
    } catch {
      disableCaptions();
    } finally {
      clearTimeout(timeout);
    }
  }

  async function connect(shareTurns: boolean) {
    if (turns && shareTurns) {
      const result = await liveTurnsFor(turns, sessionHash, challenge).fetch('https://voice-relay.internal/', {
        headers: { Upgrade: 'websocket' },
      });
      turnSocket = result.webSocket ?? undefined;
      if (!turnSocket) throw new Error('Voice relay unavailable');
      turnSocket.accept();
      if (closed) {
        turnSocket.close(1000);
        return;
      }
      turnSocket.addEventListener('message', ({ data }) => {
        if (typeof data === 'string') sendText('ChatTurn', data);
      });
    }
    const response = await fetch(AGENT_URL, {
      headers: { Upgrade: 'websocket', Authorization: 'Token ' + voice.apiKey },
      redirect: 'manual',
      signal: controller.signal,
    });
    upstream = response.webSocket ?? undefined;
    if (!upstream) {
      await response.body?.cancel();
      throw new Error('Deepgram upgrade failed');
    }
    upstream.binaryType = 'arraybuffer';
    upstream.accept();
    if (closed) {
      upstream.close(1000);
      return;
    }
    upstream.addEventListener('close', () => finish(1011, 'Error'));
    upstream.addEventListener('error', () => finish(1011, 'Error'));
    upstream.addEventListener('message', ({ data }) => {
      if (closed) return;
      try {
        if (typeof data !== 'string') {
          if (finishing || !ready || !key || !(data instanceof ArrayBuffer)) return;
          const cipher = createCipheriv('aes-256-gcm', key, frameIv(2, outputSequence++));
          proxy.send(Buffer.concat([cipher.update(Buffer.from(data)), cipher.final(), cipher.getAuthTag()]));
          return;
        }
        const { type, role, content } = JSON.parse(data);
        switch (type) {
          case 'Welcome':
            upstream!.send(JSON.stringify(deepgramSettings(voice, prompt, ticket)));
            break;
          case 'SettingsApplied':
            ready = true;
            lastAudio = Date.now();
            clearTimeout(connectTimer);
            notify(type);
            break;
          case 'ConversationText':
            // Deepgram can omit AgentThinking for custom Think providers.
            if (role === 'user') {
              captionTurn = false;
              captionPrefix = '';
              notify('AgentThinking');
            }
            if ((role === 'user' || role === 'assistant') && typeof content === 'string' && content.trim()) {
              sendTranscript(role, content.trim(), true);
            }
            break;
          case 'UserStartedSpeaking':
            captionTurn = true;
            notify(type);
            break;
          case 'AgentThinking':
          case 'AgentAudioDone':
            notify(type);
            break;
          case 'Error':
            finish(1011, 'Error');
            break;
        }
      } catch {
        finish(1011, 'Error');
      }
    });
  }

  proxy.binaryType = 'arraybuffer';
  proxy.accept();
  proxy.addEventListener('close', () => finish(1000));
  proxy.addEventListener('error', () => finish(1011));
  proxy.addEventListener('message', ({ data }) => {
    if (closed) return;
    try {
      if (started && typeof data === 'string' && data === '{"type":"Finish"}') {
        if (finishing) return;
        finishing = true;
        // Nova finalizes on silence. Flush the captured phrase without keeping
        // the microphone or the outbound audio active after the user ends.
        if (ready && upstream?.readyState === WebSocket.OPEN) {
          const silence = Buffer.alloc(MAX_PCM_BYTES);
          for (let i = 0; i < 10; i++) upstream.send(silence);
          lastAudio = Date.now();
        }
        return;
      }
      if (finishing) return;
      if (!started && typeof data === 'string' && data.length <= 1800) {
        const start = JSON.parse(data);
        if (start.type !== 'Start' || typeof start.kem !== 'string' || !/^[A-Za-z0-9+/]{1451}=$/.test(start.kem)) {
          finish(1008, 'Error');
          return;
        }
        started = true;
        key = deriveKeyV2(token, kemDecapsulate(keys.kemSk, start.kem), unb64(start.kem), 'polytech-ai/live-voice/v1/' + challenge);
        void connect(start.chatTurns === true).catch(() => finish(1011, 'Error'));
        void connectCaptions();
        return;
      }
      if (!ready || !key || upstream?.readyState !== WebSocket.OPEN ||
          !(data instanceof ArrayBuffer) || data.byteLength <= 16 ||
          data.byteLength > MAX_PCM_BYTES + 16 || data.byteLength % 2 !== 0) {
        finish(1008, 'Error');
        return;
      }
      const frame = Buffer.from(data);
      const decipher = createDecipheriv('aes-256-gcm', key, frameIv(1, inputSequence++));
      decipher.setAuthTag(frame.subarray(-16));
      const pcm = Buffer.concat([decipher.update(frame.subarray(0, -16)), decipher.final()]);
      upstream.send(pcm);
      if (captions?.readyState === WebSocket.OPEN) sendToCaptions(pcm);
      else if (captionBuffer && captionBuffer.length < 50) captionBuffer.push(pcm);
      lastAudio = Date.now();
    } catch {
      finish(1008, 'Error');
    }
  });
  proxy.send(JSON.stringify({ type: 'Challenge', nonce: challenge }));
  return new Response(null, { status: 101, webSocket: browser });
}

export function completionResponse(answer: string, stream: boolean) {
  const id = 'chatcmpl-' + crypto.randomUUID();
  const created = Math.floor(Date.now() / 1000);
  const model = 'polytech-ai';
  const headers = { 'Cache-Control': 'no-store' };
  if (!stream) return Response.json({
    id, created, model, object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }],
  }, { headers });
  const chunk = (delta: object, finish_reason: 'stop' | null = null) =>
    'data: ' + JSON.stringify({
      id, created, model, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n';
  return new Response(chunk({ role: 'assistant', content: answer }) + chunk({}, 'stop') + 'data: [DONE]\n\n', {
    headers: { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}
