/** Text normalization/tokenization/light stemming — TS port of rag/polytech_rag/text.py */

const WORD_RE = /[A-Za-zÀ-ÿА-Яа-яІіЇїЄєҐґ0-9]+(?:['’ʼ][A-Za-zÀ-ÿА-Яа-яІіЇїЄєҐґ]+)?/g;

const UK_SUFFIXES = [
  'мент', 'ами', 'ями', 'ого', 'ього', 'ому', 'ьому', 'ах', 'ях', 'ам', 'ям',
  'ас', 'яс', 'ом', 'ем', 'ою', 'єю', 'ий', 'ій', 'ти', 'ть', 'ся', 'сь',
  'а', 'я', 'е', 'є', 'и', 'і', 'о', 'у', 'ю', 'но',
];

export function normalize(text: string): string {
  return text.normalize('NFC').replace(/[’ʼ]/g, "'").toLowerCase();
}

export function tokenize(text: string): string[] {
  return normalize(text).match(WORD_RE) || [];
}

export function stem(word: string): string {
  if (word.length < 6) return word;
  for (const suf of UK_SUFFIXES) {
    if (word.endsWith(suf) && word.length - suf.length >= 4) {
      return word.slice(0, word.length - suf.length);
    }
  }
  return word;
}

export function terms(text: string): string[] {
  return tokenize(text).map(stem);
}

export function bigrams(toks: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < toks.length - 1; i++) out.push(`${toks[i]}_${toks[i + 1]}`);
  return out;
}

export function detectLang(text: string): 'uk' | 'en' {
  let cyr = 0, lat = 0;
  for (const ch of text) {
    if (ch >= 'Ѐ' && ch <= 'ӿ') cyr++;
    else if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) lat++;
  }
  return cyr > lat ? 'uk' : 'en';
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}
