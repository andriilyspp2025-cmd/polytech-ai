/**
 * LLM provider abstraction for the worker.
 *
 * Backends:
 *  - "workers-ai" (default): Cloudflare Workers AI binding (prompts never leave Cloudflare).
 *  - "nvidia": NVIDIA Build API (https://build.nvidia.com) — free tier with an nvapi key,
 *    OpenAI-compatible /v1/chat/completions, hosted open models (meta/llama-3.3-70b-instruct…).
 *    Used when LLM_BACKEND="nvidia" and the NVIDIA_API_KEY secret is set; otherwise we
 *    fall back to Workers AI.
 *
 * Both are normalized to: { content, toolCalls: [{ id, name, arguments(string) }] }.
 */

export interface ChatMsg {
  role: string;
  content: string;
  tool_calls?: any[];
  tool_call_id?: string;
  name?: string;
}

export interface LlmResult {
  content: string;
  toolCalls: { id: string; name: string; arguments: string }[];
}

function normalizeToolCalls(tcs: any[]): LlmResult['toolCalls'] {
  return (tcs || []).map((tc: any, i: number) => ({
    id: typeof tc.id === 'string' && tc.id ? tc.id : `call_${i}_${Math.random().toString(36).slice(2, 10)}`,
    name: String(tc.function?.name || tc.name || ''),
    arguments:
      typeof tc.function?.arguments === 'string'
        ? tc.function.arguments
        : JSON.stringify(tc.function?.arguments ?? tc.arguments ?? {}),
  }));
}

async function workersAiChat(env: any, opts: { messages: ChatMsg[]; tools?: any[]; maxTokens: number; toolChoice?: string }): Promise<LlmResult> {
  const res: any = await env.AI.run(env.LLM_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
    max_tokens: opts.maxTokens,
    messages: opts.messages,
    ...(opts.tools?.length ? { tools: opts.tools, ...(opts.toolChoice ? { tool_choice: opts.toolChoice } : {}) } : {}),
  });
  const msg = res?.choices?.[0]?.message;
  return {
    content: res?.response ?? msg?.content ?? '',
    toolCalls: normalizeToolCalls(res?.tool_calls || msg?.tool_calls || []),
  };
}

async function nvidiaChat(env: any, opts: { messages: ChatMsg[]; tools?: any[]; maxTokens: number; toolChoice?: string }): Promise<LlmResult> {
  const model = env.NVIDIA_MODEL || 'meta/llama-3.3-70b-instruct';
  const body = JSON.stringify({
    model,
    messages: opts.messages,
    max_tokens: opts.maxTokens,
    temperature: 0.3,
    // tool_choice:'none' forces a plain answer — small reasoning models otherwise
    // emit raw tool-call text in `content` when no tools are declared
    ...(opts.tools?.length ? { tools: opts.tools, tool_choice: opts.toolChoice || 'auto' } : {}),
  });
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${env.NVIDIA_API_KEY || env.NVIDIA_API}` };
  // free tier is rate-limited and reasoning calls are slow: retry once on 429/5xx/524
  let res: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    res = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', { method: 'POST', headers, body }).catch(() => null);
    if (res && (res.ok || (res.status !== 429 && res.status < 500))) break;
    if (attempt === 0) await new Promise((r) => setTimeout(r, 5000));
  }
  if (!res) throw new Error('NVIDIA LLM: network error');
  if (!res.ok) {
    const err = await res.text().catch(() => '');
    throw new Error(`NVIDIA LLM HTTP ${res.status}: ${err.slice(0, 300)}`);
  }
  const data: any = await res.json();
  const msg = data?.choices?.[0]?.message || {};
  return {
    content: msg.content || '',
    toolCalls: normalizeToolCalls(msg.tool_calls || []),
  };
}

export async function runChat(
  env: any,
  opts: { messages: ChatMsg[]; tools?: any[]; maxTokens: number; toolChoice?: string },
): Promise<LlmResult> {
  const backend = String(env.LLM_BACKEND || 'workers-ai').toLowerCase();
  if (backend === 'nvidia') {
    if (env.NVIDIA_API_KEY || env.NVIDIA_API) {
      try {
        return await nvidiaChat(env, opts);
      } catch (e: any) {
        // invalid/expired key (401/403) or NVIDIA unreachable — fall back to Workers AI
        if (env.AI && /HTTP 40[13]\b|network error/.test(String(e?.message || e))) return workersAiChat(env, opts);
        throw e;
      }
    }
    // no key configured — fall back to Workers AI rather than failing
    if (env.AI) return workersAiChat(env, opts);
    throw new Error('LLM_BACKEND=nvidia but NVIDIA_API_KEY is not set and no AI binding');
  }
  if (!env.AI) throw new Error('Workers AI binding missing');
  return workersAiChat(env, opts);
}
