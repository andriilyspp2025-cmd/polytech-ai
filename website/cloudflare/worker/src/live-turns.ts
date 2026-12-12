import { DurableObject } from 'cloudflare:workers';

export type LiveTurn = { id: string } & (
  | { state: 'pending' | 'failed' }
  | { state: 'complete'; question: string; answer: string; terminated?: boolean }
);

// A private, per-session relay. The websocket subscriber is registered before
// Deepgram connects. Neither messages nor subscriber metadata are written to storage.
export class LiveTurns extends DurableObject {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(null, { status: 426 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  publish(turn: LiveTurn) {
    const frame = JSON.stringify(turn);
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState === WebSocket.OPEN) {
        try { socket.send(frame); } catch { /* the subscriber disconnected */ }
      }
    }
  }
}

export function liveTurnsFor(binding: DurableObjectNamespace<LiveTurns>, sessionHash: string, nonce: string) {
  return binding.getByName(sessionHash + '.' + nonce);
}
