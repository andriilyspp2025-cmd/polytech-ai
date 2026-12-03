/**
 * Real-time lookup tools for the Nest agent — OFFICIAL LPNU sources only.
 * Same policy as the Cloudflare worker (src/webtools.ts).
 */

const ALLOWED_HOSTS = [
  'lpnu.ua', 'www.lpnu.ua', 'student.lpnu.ua', 'vns.lpnu.ua', 'staff.lpnu.ua',
  'directory.lpnu.ua', 'directory-new.lpnu.ua', 'old.lpnu.ua', 'library.lpnu.ua',
  'eom.lpnu.ua', 'vstup.lpnu.ua',
];

const UA = 'polytech-ai/1.0 (+https://github.com/zakhar-aleks/polytech-ai; official-source lookup)';
const SEARCH_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

export function isAllowedUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' || u.protocol === 'http:') && ALLOWED_HOSTS.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function cleanHtml(t: string): string {
  return t
    .replace(/<script[\s\S]*?<\/script>/gis, ' ')
    .replace(/<style[\s\S]*?<\/style>/gis, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gis, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Keep link targets for OFFICIAL hosts as "text (url)" so the agent can follow
 *  them with fetch_page (still allow-listed). External links are dropped. */
function preserveOfficialLinks(html: string): string {
  return html.replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (m, href, text) => {
    try {
      const abs = new URL(href, 'https://lpnu.ua').toString();
      if (isAllowedUrl(abs)) return `${text} (${abs})`;
    } catch { /* not a url */ }
    return text;
  });
}

import { extractPdfText } from './pdftext';

const searchCache = new Map<string, { at: number; payload: string }>();

async function ddgSearch(q: string): Promise<string | null> {
  const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
    headers: {
      'User-Agent': SEARCH_UA,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'uk-UA,uk;q=0.9,en;q=0.8',
    },
  }).catch(() => null);
  if (!res?.ok) return null;
  const html = await res.text();
  // <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=<urlencoded>">title</a>
  const blocks = html.split('class="result ').slice(1);
  const links = blocks
    .map((b) => {
      const a = /<a[^>]+class="result__a"[^>]+href="(?:https?:)?\/\/duckduckgo\.com\/l\/\?[^"]*?uddg=([^"&]+)[^"]*"[^>]*>([\s\S]*?)<\/a>/.exec(b);
      if (!a) return null;
      const sn = /class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>/.exec(b);
      return { url: decodeURIComponent(a[1]), title: cleanHtml(a[2]).slice(0, 200), snippet: sn ? cleanHtml(sn[1]).slice(0, 300) : '' };
    })
    .filter((l): l is NonNullable<typeof l> => !!l && l.url.startsWith('http') && l.url.includes('lpnu.ua'));
  return JSON.stringify(links);
}

async function mojeekSearch(q: string): Promise<string | null> {
  const res = await fetch(`https://www.mojeek.com/search?q=${encodeURIComponent(q)}`, {
    headers: { 'User-Agent': SEARCH_UA, Accept: 'text/html', 'Accept-Language': 'uk-UA,uk;q=0.9' },
  }).catch(() => null);
  if (!res?.ok) return null;
  const html = await res.text();
  const links = [...html.matchAll(/<a[^>]+class="title[^"]*"[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<p[^>]*>([\s\S]*?)<\/p>)?/g)]
    .map((m) => ({ url: m[1].replace(/&amp;/g, '&'), title: cleanHtml(m[2]).slice(0, 200), snippet: m[3] ? cleanHtml(m[3]).slice(0, 300) : '' }))
    .filter((l) => l.url.includes('lpnu.ua'));
  return JSON.stringify(links);
}


async function braveSearch(q: string): Promise<string | null> {
  const res = await fetch(`https://search.brave.com/search?q=${encodeURIComponent(q)}&source=web`, {
    headers: { 'User-Agent': SEARCH_UA, Accept: 'text/html', 'Accept-Language': 'uk-UA,uk;q=0.9' },
  }).catch(() => null);
  if (!res?.ok) return null;
  const html = await res.text();
  const links = [...html.matchAll(/<a[^>]+href="(https:\/\/[^"]*lpnu\.ua[^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
    .map((m) => ({ url: m[1].replace(/&amp;/g, '&'), title: cleanHtml(m[2]).slice(0, 200), snippet: '' }))
    .filter((l) => !l.url.includes('brave.com'));
  return JSON.stringify(links);
}

async function bingSearch(q: string): Promise<string | null> {
  const res = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(q)}&count=10`, {
    headers: { 'User-Agent': SEARCH_UA, Accept: 'text/html', 'Accept-Language': 'uk-UA,uk;q=0.9' },
  }).catch(() => null);
  if (!res?.ok) return null;
  const html = await res.text();
  const items = [...html.matchAll(/<li class="b_algo"[\s\S]*?<h2><a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)<\/li>/g)];
  const out: any[] = [];
  for (const m of items) {
    const bm = /u=a1([A-Za-z0-9_-]+)/.exec(m[1]);
    let url = m[1];
    if (bm) { try { url = Buffer.from(bm[1] + '==', 'base64url').toString('utf8'); } catch { continue; } }
    if (!url.startsWith('http') || !url.includes('lpnu.ua')) continue;
    const sn = /<p[^>]*>([\s\S]*?)<\/p>/.exec(m[3] || '');
    out.push({ url, title: cleanHtml(m[2]).slice(0, 200), snippet: sn ? cleanHtml(sn[1]).slice(0, 300) : '' });
  }
  return JSON.stringify(out);
}


/** Search lpnu.ua's OWN search engine (Drupal /search/node) — official, reliable,
 *  and guaranteed on-topic. Returns official results with titles + snippets.
 *  Sanitizes the query (Drupal returns 0 hits if year tokens like 2026/2027 are present). */
async function lpnuSearch(q: string): Promise<string | null> {
  const sanitize = (s: string) =>
    s.replace(/site:lpnu\.ua/gi, '').replace(/\blpnu\.ua\b/gi, '').replace(/\d{4}(\s*\/\s*\d{4})?/g, ' ').replace(/\s+/g, ' ').trim();
  const run = async (query: string): Promise<any[] | null> => {
    const res = await fetch(`https://lpnu.ua/search/node?keys=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'uk-UA,uk;q=0.9' },
    }).catch(() => null);
    if (!res?.ok) return null;
    const html = await res.text();
    const main = /<main[\s\S]*?<\/main>/.exec(html)?.[0] || html;
    const out: any[] = [];
    for (const m of main.matchAll(/<h[23][^>]*>\s*<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
      let url = m[1];
      if (url.startsWith('/')) url = 'https://lpnu.ua' + url;
      if (!url.includes('lpnu.ua')) continue;
      const sn = /<p[^>]*>([\s\S]*?)<\/p>/.exec(main.slice(m.index, m.index + 2000));
      out.push({ url, title: cleanHtml(m[2]).slice(0, 200), snippet: sn ? cleanHtml(sn[1]).slice(0, 300) : '' });
      if (out.length >= 8) break;
    }
    return out;
  };
  const clean = sanitize(q);
  let out = await run(clean);
  if (out && out.length) return JSON.stringify(out);
  const words = clean.split(' ').filter(Boolean);
  if (words.length > 3) {
    out = await run(words.slice(0, 3).join(' '));
    if (out && out.length) return JSON.stringify(out);
  }
  return JSON.stringify(out || []);
}

export async function webSearch(query: string, k = 5): Promise<string> {
  const q = `site:lpnu.ua ${query} lpnu.ua`;
  const cached = searchCache.get(q);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.payload;
  const raw = (await lpnuSearch(q)) || (await ddgSearch(q)) || (await mojeekSearch(q)) || (await braveSearch(q)) || (await bingSearch(q));
  let results: any[] = [];
  try { results = JSON.parse(raw || '[]'); } catch { results = []; }
  const seen = new Set<string>();
  const out: any[] = [];
  for (const l of results) {
    if (seen.has(l.url)) continue;
    seen.add(l.url);
    out.push(l);
    if (out.length >= k) break;
  }
  const payload = JSON.stringify({ ok: out.length > 0, results: out });
  searchCache.set(q, { at: Date.now(), payload });
  return payload;
}

export async function fetchPage(url: string, maxChars = 8000): Promise<string> {
  if (!isAllowedUrl(url)) return JSON.stringify({ ok: false, error: 'Only official lpnu.ua hosts are allowed' });
  const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' }).catch(() => null);
  if (!res?.ok) return JSON.stringify({ ok: false, error: `fetch HTTP ${res?.status}` });
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('pdf') || /\.pdf($|\?)/i.test(new URL(res.url).pathname)) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > 5_000_000) return JSON.stringify({ ok: false, error: 'PDF too large' });
    const text = await extractPdfText(buf, Math.max(maxChars, 80000));
    return JSON.stringify({ ok: true, url: res.url, kind: 'pdf', text });
  }
  const text = cleanHtml(preserveOfficialLinks(await res.text()));
  return JSON.stringify({ ok: true, url: res.url, kind: 'html', text: text.slice(0, maxChars) });
}

export const WEB_TOOLS = [
  {
    type: 'function' as const,
    function: {
      name: 'web_search',
      description:
        'Real-time search on OFFICIAL LPNU sources only (forced site:lpnu.ua). Use for CURRENT info: session/exam dates, schedules, deadlines, news, order changes. Returns official lpnu.ua links with titles and snippets.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'Search query (site:lpnu.ua added automatically)' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'fetch_page',
      description: 'Fetch and read a page or PDF from an official lpnu.ua host (lpnu.ua, student.lpnu.ua, vns.lpnu.ua, directory.lpnu.ua…). PDFs are converted to text. Use after web_search to read the actual dates/content — e.g. the hrafiky-navchalnoho-protsesu page links schedule PDFs (grafik*.pdf) with week-by-week dates; fetch those to answer "коли сесія/канікули". Returns cleaned text (truncated).',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Full https URL of an official lpnu.ua page' } },
        required: ['url'],
      },
    },
  },
];

export async function executeWebTool(name: string, args: Record<string, unknown>): Promise<string> {
  if (name === 'web_search') return webSearch(String(args.query || ''));
  if (name === 'fetch_page') return fetchPage(String(args.url || ''));
  return JSON.stringify({ ok: false, error: `unknown tool: ${name}` });
}
