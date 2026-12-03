// Minimal PDF text extractor, no dependencies. Works in Node >= 18 and Cloudflare Workers
// (uses only DecompressionStream + TextDecoder).
//
// Strategy:
//  1. Scan all "N 0 obj ... stream ... endstream" blocks.
//  2. Inflate FlateDecode streams (DecompressionStream('deflate') handles zlib too).
//  3. Build CID->unicode maps for embedded TrueType fonts (FontFile2) from their 'cmap'
//     (formats 0/4/6/12) and, if present, a ToUnicode CMap (bfchar/bfrange).
//  4. For every content stream, decode text-showing operators: <hex> Tj, (lit) Tj, [...] TJ.
//     Hex strings in Identity-H fonts are 2-byte CIDs -> mapped via the font map.
//     Literal strings are decoded as PDFDocEncoding-ish (latin1) — fine for ASCII/digits.
//  5. Insert newlines on Td/TD/T* operators to keep table rows readable.
//
// usage: node pdftext.mjs <in.pdf> [out.txt]

import { readFileSync, writeFileSync } from 'node:fs';

const MAC_NAMES = ['.notdef','.null','nonmarkingreturn','space','exclam','quotedbl','numbersign','dollar','percent','ampersand','quotesingle','parenleft','parenright','asterisk','plus','comma','hyphen','period','slash','zero','one','two','three','four','five','six','seven','eight','nine','colon','semicolon','less','equal','greater','question','at','A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','V','W','X','Y','Z','bracketleft','backslash','bracketright','asciicircum','underscore','grave','a','b','c','d','e','f','g','h','i','j','k','l','m','n','o','p','q','r','s','t','u','v','w','x','y','z','braceleft','bar','braceright','asciitilde'];

// Adobe Cyrillic glyph names afii10017.. -> U+0410..
function afiiToUni(n) {
  const m = /^afii(\d+)$/.exec(n);
  if (!m) return null;
  const v = parseInt(m[1], 10);
  if (v >= 10017 && v <= 10017 + 65) return 0x0410 + (v - 10017); // А-я except ё etc approximations
  if (v === 10033) return 0x0401; // Ё
  if (v === 10081) return 0x0451; // ё
  return null;
}
function glyphNameToUni(n) {
  if (!n) return null;
  let m = /^uni([0-9A-Fa-f]{4,6})$/.exec(n);
  if (m) return parseInt(m[1], 16);
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(n);
  if (m) return parseInt(m[1], 16);
  const a = afiiToUni(n);
  if (a) return a;
  const idx = MAC_NAMES.indexOf(n);
  if (idx >= 32 && idx < 127) return idx; // standard ascii names
  return null;
}

async function inflate(data) {
  try {
    const ds = new DecompressionStream('deflate');
    const stream = new Blob([data]).stream().pipeThrough(ds);
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

function u16(b, o) { return (b[o] << 8) | b[o + 1]; }
function i16(b, o) { const v = u16(b, o); return v >= 0x8000 ? v - 0x10000 : v; }
function u32(b, o) { return (b[o] * 0x1000000) + ((b[o+1] << 16) | (b[o+2] << 8) | b[o+3]); }

// parse sfnt tables; build gid->unicode from cmap and post
function fontMaps(font) {
  const out = new Map();
  if (!font || font.length < 12) return out;
  const magic = u32(font, 0);
  if (magic !== 0x00010000 && magic !== 0x4f54544f && magic !== 0x74727565) return out;
  const nt = u16(font, 4);
  const tabs = {};
  for (let i = 0; i < nt; i++) {
    const off = 12 + i * 16;
    const tag = String.fromCharCode(font[off], font[off+1], font[off+2], font[off+3]);
    tabs[tag] = { o: u32(font, off + 8), l: u32(font, off + 12) };
  }
  if (tabs.cmap) {
    const cm = font.subarray(tabs.cmap.o, tabs.cmap.o + tabs.cmap.l);
    const n = u16(cm, 2);
    const prefs = [[3,10],[3,1],[0,6],[0,4],[3,0],[0,3],[0,2],[0,1],[0,0]];
    let best = null;
    for (let i = 0; i < n; i++) {
      const pid = u16(cm, 4 + i * 8), eid = u16(cm, 6 + i * 8), soff = u32(cm, 8 + i * 8);
      const fmt = u16(cm, soff);
      const rank = prefs.findIndex(([p, e]) => p === pid && e === eid);
      if (rank >= 0 && (best === null || rank < best.rank)) best = { soff, fmt, rank };
    }
    if (best) {
      const { soff, fmt } = best;
      if (fmt === 4) {
        const segX2 = u16(cm, soff + 6); const seg = segX2 / 2; const b = soff + 14;
        for (let i = 0; i < seg; i++) {
          const end = u16(cm, b + i * 2);
          const start = u16(cm, b + segX2 + 2 + i * 2);
          const delta = i16(cm, b + 2 * segX2 + 2 + i * 2);
          const ro = u16(cm, b + 3 * segX2 + 2 + i * 2);
          for (let c = start; c <= Math.min(end, 0xffff); c++) {
            if (c === 0xffff) continue;
            let gid;
            if (ro === 0) gid = (c + delta) & 0xffff;
            else {
              const gi = b + 3 * segX2 + 2 + i * 2 + ro + 2 * (c - start);
              gid = u16(cm, gi);
              if (gid) gid = (gid + delta) & 0xffff;
            }
            if (gid) out.set(gid, c);
          }
        }
      } else if (fmt === 12) {
        const ng = u32(cm, soff + 12); let p = soff + 16;
        for (let i = 0; i < ng; i++) {
          const s = u32(cm, p), e = u32(cm, p + 4), g = u32(cm, p + 8); p += 12;
          for (let c = s; c <= e && c <= s + 0x20000; c++) out.set(g + (c - s), c);
        }
      } else if (fmt === 6) {
        const first = u16(cm, soff + 6), cnt = u16(cm, soff + 8);
        for (let i = 0; i < cnt; i++) out.set(first + i, u16(cm, soff + 10 + i * 2));
      } else if (fmt === 0) {
        for (let i = 0; i < 256; i++) out.set(i, cm[soff + 6 + i]);
      }
    }
  }
  if (tabs.post && u32(font, tabs.post.o) === 0x00020000) {
    const p = font.subarray(tabs.post.o, tabs.post.o + tabs.post.l);
    const n = u16(p, 32);
    const names = [];
    let q = 34 + 2 * n;
    for (let i = 0; i < n; i++) {
      const ln = p[q]; names.push(String.fromCharCode(...p.subarray(q + 1, q + 1 + ln))); q += 1 + ln;
    }
    let numGlyphs = 0;
    if (tabs.maxp) numGlyphs = u16(font, tabs.maxp.o + 4);
    for (let gid = 258; gid < 258 + n && gid < numGlyphs; gid++) {
      const ix = u16(p, 34 + (gid - 258) * 2);
      const nm = ix < 258 ? MAC_NAMES[ix] : names[ix - 258];
      const uni = glyphNameToUni(nm);
      if (uni && !out.has(gid)) out.set(gid, uni);
    }
  }
  return out;
}

// parse a ToUnicode CMap (bfchar/bfrange) -> cid->unicode
function parseToUnicode(txt) {
  const map = new Map();
  const dec = (h) => {
    let s = '';
    for (let i = 0; i + 1 < h.length; i += 2) {
      const cp = parseInt(h.substr(i, 4), 16);
      s += String.fromCodePoint(cp > 0xffff ? 0xfffd : cp);
    }
    return s;
  };
  for (const m of txt.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const mm of m[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(parseInt(mm[1], 16), dec(mm[2]));
    }
  }
  for (const m of txt.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const mm of m[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const lo = parseInt(mm[1], 16), hi = parseInt(mm[2], 16), base = parseInt(mm[3], 16);
      for (let c = lo; c <= Math.min(hi, lo + 0xffff); c++) map.set(c, String.fromCodePoint(base + (c - lo)));
    }
  }
  return map;
}

function decodeLiteral(bytes) {
  // PDF literal string -> bytes with escapes
  const out = [];
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 0x5c && i + 1 < bytes.length) {
      const n = bytes[i + 1];
      if (n >= 0x30 && n <= 0x37) { // octal
        let j = i + 1, oct = '';
        while (j < bytes.length && oct.length < 3 && bytes[j] >= 0x30 && bytes[j] <= 0x37) { oct += String.fromCharCode(bytes[j]); j++; }
        out.push(parseInt(oct, 8) & 0xff); i = j - 1; continue;
      }
      const map = { 0x6e: 0x0a, 0x72: 0x0d, 0x74: 0x09, 0x62: 0x08, 0x66: 0x0c, 0x28: 0x28, 0x29: 0x29, 0x5c: 0x5c };
      out.push(map[n] ?? n); i++; continue;
    }
    out.push(c);
  }
  return out;
}

export async function extractPdfText(pdfBytes) {
  const data = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
  // collect objects
  const objs = []; // {num, dict:Uint8Array, stream:Uint8Array|null}
  const re = /(\d+)\s+0\s+obj\s*(<<[\s\S]*?>>)?/g;
  let m;
  const textDecoder = new TextDecoder('latin1');
  while ((m = re.exec(textDecoder.decode(data)))) {
    const num = parseInt(m[1], 10);
    const dictStr = m[2] || '';
    const after = m.index + m[0].length;
    let stream = null;
    const rest = data.subarray(after, after + 16);
    const restStr = textDecoder.decode(rest);
    if (/^\s*stream\r?\n/.test(restStr)) {
      const sStart = after + restStr.indexOf('stream') + 6 + (restStr[restStr.indexOf('stream') + 6] === '\r' ? 2 : 1);
      let sEnd = data.indexOf(Buffer ? Buffer.from('endstream') : new TextEncoder().encode('endstream'), sStart);
      // avoid Buffer in workers: manual search
      if (sEnd < 0) {
        const needle = [0x65, 0x6e, 0x64, 0x73, 0x74, 0x72, 0x65, 0x61, 0x6d];
        sEnd = -1;
        outer: for (let i = sStart; i < data.length - 9; i++) {
          for (let j = 0; j < 9; j++) if (data[i + j] !== needle[j]) continue outer;
          sEnd = i; break outer;
        }
      }
      if (sEnd > sStart) {
        let s = data.subarray(sStart, sEnd);
        if (s[s.length - 2] === 0x0d && s[s.length - 1] === 0x0a) s = s.subarray(0, s.length - 2);
        else if (s[s.length - 1] === 0x0a) s = s.subarray(0, s.length - 1);
        stream = s;
      }
    }
    objs.push({ num, dict: dictStr, stream });
  }
  const byNum = new Map(objs.map((o) => [o.num, o]));

  const inflated = new Map(); // num -> Uint8Array | null
  for (const o of objs) {
    if (o.stream && /FlateDecode/.test(o.dict)) {
      inflated.set(o.num, await inflate(o.stream));
    }
  }
  const streamOf = (o) => inflated.get(o.num) ?? o.stream;

  // font resources: Type0 font obj -> {toUni: Map, fontFile: Map}
  const fontInfo = new Map(); // fontObjNum -> {cid: Map}
  for (const o of objs) {
    const d = o.dict;
    if (!/\/Type\s*\/Font/.test(d)) continue;
    let toUni = null, ffMap = null;
    const tu = /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(d);
    if (tu) {
      const tObj = byNum.get(parseInt(tu[1], 10));
      const s = tObj ? streamOf(tObj) : null;
      if (s) toUni = parseToUnicode(new TextDecoder('latin1').decode(s));
    }
    const desc = /\/FontDescriptor\s+(\d+)\s+0\s+R/.exec(d);
    let ff = null;
    if (desc) {
      const dObj = byNum.get(parseInt(desc[1], 10));
      const dd = dObj ? dObj.dict : '';
      const f2 = /\/FontFile2\s+(\d+)\s+0\s+R/.exec(dd);
      if (f2) ff = parseInt(f2[1], 10);
    }
    if (ff === null) {
      const f2 = /\/FontFile2\s+(\d+)\s+0\s+R/.exec(d);
      if (f2) ff = parseInt(f2[1], 10);
    }
    if (ff !== null) {
      const fObj = byNum.get(ff);
      const s = fObj ? streamOf(fObj) : null;
      if (s) ffMap = fontMaps(s);
    }
    if (toUni || ffMap) fontInfo.set(o.num, { toUni, ffMap });
  }

  // resources: page -> font name -> font obj. Simplify: global name->obj map.
  const nameToFont = new Map();
  for (const o of objs) {
    const d = o.dict;
    const fontDict = /\/Font\s*<<(?![\s\S]*?>>[\s\S]*?\/Font\s*<<)([\s\S]*?)>>/.exec(d);
    if (!fontDict) continue;
    for (const fm of fontDict[1].matchAll(/\/([A-Za-z0-9]+)\s+(\d+)\s+0\s+R/g)) {
      nameToFont.set(fm[1], parseInt(fm[2], 10));
    }
  }
  // also flat /Font << /F1 5 0 R ... >> anywhere
  for (const o of objs) {
    const d = o.dict;
    for (const fm of d.matchAll(/\/([Ff][A-Za-z0-9]*)\s+(\d+)\s+0\s+R/g)) {
      if (!nameToFont.has(fm[1])) nameToFont.set(fm[1], parseInt(fm[2], 10));
    }
  }

  // merged fallback map (union of all fonts) for when we can't track Tf
  const union = new Map();
  for (const [, fi] of fontInfo) {
    if (fi.ffMap) for (const [k, v] of fi.ffMap) if (!union.has(k)) union.set(k, v);
    if (fi.toUni) for (const [k, v] of fi.toUni) if (!union.has(k)) union.set(k, typeof v === 'number' ? v : v.codePointAt(0));
  }

  // decode content streams
  const out = [];
  for (const o of objs) {
    const s = streamOf(o);
    if (!s) continue;
    const c = textDecoder.decode(s);
    if (!/\bBT\b/.test(c)) continue;
    let curFont = null;
    const parts = [];
    const tokenRe = /\/(F[A-Za-z0-9]*)\s+[\d.]+\s+Tf|<([0-9A-Fa-f\s]+)>|(\((?:[^()\\]|\\.)*\))|\[(.*?)\]\s*TJ|\bT[dD*]\b/g;
    let tm;
    while ((tm = tokenRe.exec(c))) {
      if (tm[1]) curFont = tm[1];
      else if (tm[2] !== undefined) {
        const h = tm[2].replace(/\s/g, '');
        const bytes = [];
        for (let i = 0; i + 1 < h.length; i += 2) bytes.push(parseInt(h.substr(i, 2), 16));
        if (h.length % 2) bytes.push(parseInt(h[h.length - 1] + '0', 16));
        let map = null;
        const fObj = curFont ? nameToFont.get(curFont) : null;
        const fi = fObj !== undefined ? fontInfo.get(fObj) : null;
        if (fi) map = fi.toUni ?? fi.ffMap ?? null;
        if (!map) map = union;
        let str = '';
        if (map && map.size) {
          for (let i = 0; i < bytes.length; i += 2) {
            const cid = (bytes[i] << 8) | (bytes[i + 1] ?? 0);
            const v = map.get(cid);
            str += v !== undefined ? (typeof v === 'number' ? String.fromCodePoint(v) : v) : '�';
          }
        } else {
          str = String.fromCharCode(...bytes);
        }
        parts.push(str);
      } else if (tm[3] !== undefined) {
        const lit = decodeLiteral(tm[3].slice(1, -1).split('').map((ch) => ch.charCodeAt(0)));
        parts.push(String.fromCharCode(...lit));
      } else if (tm[4] !== undefined) {
        for (const hm of tm[4].matchAll(/<([0-9A-Fa-f\s]+)>/g)) {
          const h = hm[1].replace(/\s/g, '');
          const bytes = [];
          for (let i = 0; i + 1 < h.length; i += 2) bytes.push(parseInt(h.substr(i, 2), 16));
          let map = null;
          const fObj = curFont ? nameToFont.get(curFont) : null;
          const fi = fObj !== undefined ? fontInfo.get(fObj) : null;
          if (fi) map = fi.toUni ?? fi.ffMap ?? null;
          if (!map) map = union;
          let str = '';
          for (let i = 0; i < bytes.length; i += 2) {
            const cid = (bytes[i] << 8) | (bytes[i + 1] ?? 0);
            const v = map.get(cid);
            str += v !== undefined ? (typeof v === 'number' ? String.fromCodePoint(v) : v) : '�';
          }
          parts.push(str);
        }
      } else if (tm[0].startsWith('T')) {
        parts.push('\n');
      }
    }
    out.push(parts.join(' ').replace(/ +/g, ' ').replace(/\n+/g, '\n'));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// CLI
const [inPath, outPath] = process.argv.slice(2);
if (inPath) {
  const buf = readFileSync(inPath);
  const text = await extractPdfText(new Uint8Array(buf));
  if (outPath) writeFileSync(outPath, text, 'utf8');
  else console.log(text.slice(0, 3000));
  console.error(`[pdftext] ${inPath}: ${text.length} chars`);
}
