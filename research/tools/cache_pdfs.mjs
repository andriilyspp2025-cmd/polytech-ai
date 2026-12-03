// Warm the worker KV cache with extracted text of official LPNU PDFs.
// Usage: node research/tools/cache_pdfs.mjs [--urls-only]
//   1. discovers grafik*.pdf links on lpnu.ua/hrafiky-navchalnoho-protsesu (+ the
//      regulation PDFs from research/raw/study/manifest.json)
//   2. downloads each PDF, extracts text (pdfjs-dist first; falls back to the
//      dependency-free pdftext.mjs for Identity-H fonts without ToUnicode)
//   3. uploads to KV:  pdftext:<url>  and  pdfmeta:<url> {etag,lastmod,at}
//      via `wrangler kv key put --namespace-id <id> --path <file>`
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { extractPdfText } from './pdftext.mjs';

const KV_NS = '7554ee6a95094f139c6a99fd7122e2e1';
const UA = 'polytech-ai-research/1.0 (+https://github.com/zakhar-aleks/polytech-ai)';
const ROOT = new URL('../../', import.meta.url).pathname;

async function get(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res;
}

async function pdfjsText(buf) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: true }).promise;
  let out = '';
  for (let p = 1; p <= Math.min(doc.numPages, 40); p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    out += tc.items.map((i) => i.str).join(' ') + '\n';
  }
  // mojibake heuristic: proper Cyrillic should dominate
  const cyr = (out.match(/[А-Яа-яіїєґА-ЯІЇЄҐ]/g) || []).length;
  const weird = (out.match(/[ÌÍ³¤§¦¹²³FIG]/g) || []).length;
  return { text: out.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim(), cyr, weird };
}

async function extractBest(buf) {
  try {
    const r = await pdfjsText(buf);
    if (r.cyr > 200 && r.weird < r.cyr / 4) return r.text.slice(0, 90000);
  } catch { /* fall through */ }
  const t = await extractPdfText(new Uint8Array(buf), 90000);
  return t;
}

function kvPut(key, file) {
  execFileSync('npx', ['wrangler', 'kv', 'key', 'put', key, '--path', file, '--namespace-id', KV_NS], { cwd: ROOT, stdio: 'pipe' });
}

async function main() {
  const urls = new Set();
  // schedule PDFs from the hrafiky page
  try {
    const res = await get('https://lpnu.ua/hrafiky-navchalnoho-protsesu');
    const html = await res.text();
    for (const m of html.matchAll(/href="(https:\/\/lpnu\.ua[^"]*\.pdf)"/g)) urls.add(m[1]);
  } catch (e) { console.error('hrafiky page failed:', e.message); }
  // regulation PDFs from the scrape manifest
  try {
    const man = JSON.parse(readFileSync(join(ROOT, 'research/raw/study/manifest.json'), 'utf8'));
    for (const f of man.fetched || []) if (f.url.endsWith('.pdf')) urls.add(f.url);
  } catch { /* no manifest */ }

  console.log(`discovered ${urls.size} PDFs`);
  const dir = mkdtempSync(join(tmpdir(), 'pdfcache-'));
  let ok = 0, fail = 0;
  for (const url of urls) {
    try {
      const res = await get(url);
      const etag = res.headers.get('etag');
      const lastmod = res.headers.get('last-modified');
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 5_000_000) { console.log('SKIP (too big)', url); continue; }
      const text = await extractBest(buf);
      if (!text || text.length < 200) throw new Error('empty text');
      const tf = join(dir, 't.txt'); writeFileSync(tf, text);
      kvPut(`pdftext:${url}`, tf);
      const mf = join(dir, 'm.json'); writeFileSync(mf, JSON.stringify({ etag, lastmod, at: Date.now(), bytes: buf.length }));
      kvPut(`pdfmeta:${url}`, mf);
      console.log(`OK  ${url.split('/').pop()}  ${buf.length} B -> ${text.length} chars`);
      ok++;
    } catch (e) {
      console.log(`FAIL ${url}: ${e.message}`);
      fail++;
    }
  }
  console.log(`done: ${ok} cached, ${fail} failed`);
}

main();
