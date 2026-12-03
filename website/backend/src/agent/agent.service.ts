import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';
import { RagService, RagHit } from '../rag/rag.service';
import { detectLang } from '../rag/text';
import { offTopicReply } from './scope';
import { WEB_TOOLS, executeWebTool } from './webtools';

/**
 * Agentic layer: the assistant runs a tool-use loop against an
 * OpenAI-compatible LLM. Tools are privacy-preserving and LPNU-grounded:
 *   - kb_search: hybrid retrieval over the LPNU knowledge base (RAG)
 *   - official_links: list official source URLs from the KB
 *   - current_datetime: server time (for "as of" answers)
 * No external network calls beyond the configured LLM endpoint by default.
 */

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface AgentResult {
  answer: string;
  lang: string;
  sources: string[];
  toolCalls: Array<{ name: string; args: Record<string, unknown>; ok: boolean }>;
}

const TOOLS = [
  ...WEB_TOOLS,
  {
    type: 'function' as const,
    function: {
      name: 'kb_search',
      description:
        'Search the LPNU knowledge base (university rules, services, schedules, dorms, scholarships, Erasmus+, integrity, privacy). Use for ANY question about Lviv Polytechnic. Returns grounded fragments with sources.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query (same language as the user)' },
          k: { type: 'number', description: 'Number of fragments (default 6)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'official_links',
      description: 'List all official LPNU source URLs present in the knowledge base.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'current_datetime',
      description: 'Current server date/time (UTC ISO). Use to date-stamp answers.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);
  private systemPromptUk = '';
  private systemPromptEn = '';

  constructor(private readonly rag: RagService) {}

  onModuleInit() {
    const dir = config.rag.promptsDir;
    try {
      this.systemPromptUk = fs.readFileSync(path.join(dir, 'system-prompt.md'), 'utf-8');
      this.systemPromptEn = fs.readFileSync(path.join(dir, 'system-prompt.en.md'), 'utf-8');
    } catch {
      this.logger.warn(`System prompts not found in ${dir} — using fallback`);
      this.systemPromptUk = this.systemPromptEn =
        'You are Polytech AI, an assistant for LPNU students. Follow academic integrity, safety and privacy rules.';
    }
  }

  private systemPrompt(lang: string): string {
    return lang === 'en' ? this.systemPromptEn : this.systemPromptUk;
  }

  private async executeTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ ok: boolean; content: string; hits?: RagHit[] }> {
    if (name === 'kb_search') {
      const hits = this.rag.search(String(args.query || ''), Number(args.k) || undefined);
      return { ok: true, content: this.rag.buildContext(hits), hits };
    }
    if (name === 'official_links') {
      return { ok: true, content: JSON.stringify(this.rag.allSources(), null, 2) };
    }
    if (name === 'current_datetime') {
      return { ok: true, content: new Date().toISOString() };
    }
    if (name === 'web_search' || name === 'fetch_page') {
      const out = await executeWebTool(name, args);
      return { ok: true, content: out };
    }
    return { ok: false, content: `unknown tool: ${name}` };
  }

  private async callLlm(messages: ChatMessage[]): Promise<ChatMessage> {
    const { baseUrl, apiKey, model, temperature, maxTokens, timeoutMs } = config.llm;
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({ model, messages, tools: TOOLS, temperature, max_tokens: maxTokens }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const data: any = await res.json();
      const choice = data.choices?.[0]?.message || {};
      return {
        role: 'assistant',
        content: choice.content || '',
        tool_calls: choice.tool_calls?.map((tc: any) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.function.name, arguments: tc.function.arguments },
        })),
      };
    } finally {
      clearTimeout(t);
    }
  }

  /** Mock mode (LLM_MOCK=1): exercises the full tool loop without an LLM, for tests/dev. */
  private async mockRun(userMessage: string, lang: string): Promise<AgentResult> {
    const hits = this.rag.search(userMessage, config.rag.topK, lang);
    const sources = [...new Set(hits.flatMap((h) => h.sources))];
    const answer =
      `[MOCK LLM — agent loop test, no model call]\n` +
      `Запит: ${userMessage}\n\nЗнайдено фрагментів KB: ${hits.length} ` +
      `(${hits.map((h) => h.doc_id).join(', ')})`;
    return {
      answer,
      lang,
      sources,
      toolCalls: [{ name: 'kb_search', args: { query: userMessage, k: config.rag.topK }, ok: true }],
    };
  }

  async run(userMessage: string, history: ChatMessage[] = []): Promise<AgentResult> {
    const lang = detectLang(userMessage);

    // Scope guard: clearly off-topic questions get a polite canned decline (no LLM call).
    // The system prompt (§3) enforces the same rule for ambiguous cases.
    const declined = offTopicReply(userMessage, lang);
    if (declined) {
      return { answer: declined, lang, sources: [], toolCalls: [{ name: 'scope_guard', args: { reason: 'off-topic' }, ok: true }] };
    }

    if (config.llm.mock) return this.mockRun(userMessage, lang);

    const messages: ChatMessage[] = [
      { role: 'system', content: this.systemPrompt(lang) },
      ...history.slice(-8),
      { role: 'user', content: userMessage },
    ];

    const toolTrace: AgentResult['toolCalls'] = [];
    const sources = new Set<string>();
    const MAX_ITER = 4;

    for (let i = 0; i <= MAX_ITER; i++) {
      const reply = await this.callLlm(messages);
      messages.push(reply);

      if (!reply.tool_calls?.length) {
        // cite only sources the answer actually references; else the top hit's source
        const all = [...sources];
        const cited = all.filter((u) => (reply.content || '').includes(u));
        return { answer: reply.content, lang, sources: cited.length ? cited : all.slice(0, 1), toolCalls: toolTrace };
      }

      for (const tc of reply.tool_calls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.function.arguments || '{}');
        } catch {
          args = {};
        }
        const result = await this.executeTool(tc.function.name, args);
        toolTrace.push({ name: tc.function.name, args, ok: result.ok });
        if (result.hits) for (const h of result.hits) for (const s of h.sources) sources.add(s);
        messages.push({ role: 'tool', tool_call_id: tc.id, name: tc.function.name, content: result.content.slice(0, 12000) });
      }
    }
    const last = [...messages].reverse().find((m) => m.role === 'assistant');
    const answer = last?.content || '(Агент досяг ліміту ітерацій інструментів.)';
    const all = [...sources];
    const cited = all.filter((u) => answer.includes(u));
    return {
      answer,
      lang,
      sources: cited.length ? cited : all.slice(0, 1),
      toolCalls: toolTrace,
    };
  }
}
