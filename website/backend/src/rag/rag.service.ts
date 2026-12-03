import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import * as fs from 'fs';
import { config } from '../config';
import { terms, bigrams, detectLang, jaccard } from './text';

export interface RagChunk {
  chunk_id: string;
  doc_id: string;
  title: string;
  heading: string;
  lang: string;
  topics: string[];
  sources: string[];
  text: string;
}

export interface RagHit {
  chunk_id: string;
  doc_id: string;
  title: string;
  heading: string;
  lang: string;
  score: number;
  text: string;
  sources: string[];
}

interface IndexFile {
  meta: Record<string, unknown>;
  vector_kind: string;
  chunks: RagChunk[];
  vectors: Record<string, Record<string, number>>;
  df: Record<string, number>;
  n_docs: number;
  avgdl: number;
}

/**
 * Hybrid retrieval over the JSON index built by `python3 -m rag.polytech_rag ingest`.
 * Mirrors the Python retriever: sparse IDF-hashing cosine + BM25 + lang/topic
 * boosts + near-duplicate suppression + per-document cap.
 */
@Injectable()
export class RagService implements OnModuleInit {
  private readonly logger = new Logger(RagService.name);
  private index: IndexFile | null = null;
  /** sparse vectors with numeric keys for fast dot products */
  private vectors: Map<string, Map<number, number>> = new Map();

  onModuleInit() {
    const p = config.rag.indexPath;
    if (!fs.existsSync(p)) {
      this.logger.warn(`RAG index not found at ${p} — run "python3 -m rag.polytech_rag ingest" first. RAG disabled.`);
      return;
    }
    const raw = JSON.parse(fs.readFileSync(p, 'utf-8')) as IndexFile;
    this.index = raw;
    for (const [cid, vec] of Object.entries(raw.vectors)) {
      const m = new Map<number, number>();
      for (const [h, w] of Object.entries(vec)) m.set(parseInt(h, 10), w);
      this.vectors.set(cid, m);
    }
    this.logger.log(`RAG index loaded: ${raw.chunks.length} chunks (${raw.meta?.backend || 'unknown'} backend)`);
  }

  get stats() {
    return {
      available: !!this.index,
      chunks: this.index?.chunks.length ?? 0,
      docs: this.index?.meta?.n_source_docs ?? 0,
      backend: this.index?.meta?.backend ?? null,
    };
  }

  private embedSparse(text: string): Map<number, number> {
    const toks = terms(text);
    const feats = toks.concat(bigrams(toks));
    const n = Math.max(this.index?.n_docs || 1, 1);
    const vec = new Map<number, number>();
    for (const f of feats) {
      const h = hashFeat(f);
      const idf = this.index?.df && f in this.index.df
        ? Math.log((1 + n) / (1 + this.index.df[f])) + 1
        : Math.log(1 + n);
      vec.set(h, (vec.get(h) || 0) + idf);
    }
    let norm = 0;
    for (const v of vec.values()) norm += v * v;
    norm = Math.sqrt(norm) || 1;
    for (const [h, v] of vec) vec.set(h, v / norm);
    return vec;
  }

  private bm25(queryTerms: string[], chunkText: string): number {
    if (!this.index || !this.index.n_docs) return 0;
    const tf = new Map<string, number>();
    for (const t of terms(chunkText)) tf.set(t, (tf.get(t) || 0) + 1);
    const dl = [...tf.values()].reduce((a, b) => a + b, 0);
    const avgdl = this.index.avgdl || 1;
    const k1 = 1.5, b = 0.75;
    let score = 0;
    for (const t of new Set(queryTerms)) {
      const idf = Math.log((1 + this.index.n_docs) / (1 + (this.index.df[t] || 0))) + 1;
      const f = tf.get(t) || 0;
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * (dl / avgdl)));
    }
    return score;
  }

  search(query: string, k?: number, lang?: string): RagHit[] {
    if (!this.index) return [];
    const topK = k || config.rag.topK;
    const qlang = lang || detectLang(query);
    const qTerms = terms(query);
    const qAll = qTerms.concat(bigrams(qTerms));
    const qVec = this.embedSparse(query);

    const bm = new Map<string, number>();
    let maxBm = 1;
    for (const ch of this.index.chunks) {
      const s = this.bm25(qTerms, ch.text);
      bm.set(ch.chunk_id, s);
      if (s > maxBm) maxBm = s;
    }

    const scored: Array<{ score: number; ch: RagChunk; matched: number }> = [];
    for (const ch of this.index.chunks) {
      const vec = this.vectors.get(ch.chunk_id);
      let dense = 0;
      if (vec) {
        const [small, large] = qVec.size <= vec.size ? [qVec, vec] : [vec, qVec];
        for (const [h, v] of small) dense += v * (large.get(h) || 0);
      }
      dense = Math.max(dense, 0);
      const score =
        config.rag.denseWeight * dense +
        config.rag.bm25Weight * ((bm.get(ch.chunk_id) || 0) / maxBm) +
        (ch.lang === qlang ? 0.08 : 0) +
        (ch.topics?.some((t) => qAll.includes(t.toLowerCase())) ? 0.08 : 0);
      if (score >= config.rag.minScore) {
        const toks = new Set(terms(ch.text));
        scored.push({ score, ch, matched: qTerms.filter((t) => toks.has(t)).length });
      }
    }
    scored.sort((a, b) => b.score - a.score);

    // Relevance gate: drop hash-collision junk — keep only hits that contain an
    // actual query term, or are very strong matches relative to the top hit.
    const top = scored.length ? scored[0].score : 0;
    const threshold = Math.max(0.12, 0.45 * top);
    const relevant = scored.filter((s) => s.score >= threshold && (s.matched > 0 || s.score >= 0.55 * top));

    const selected: Array<{ score: number; ch: RagChunk }> = [];
    const perDoc = new Map<string, number>();
    const pickedTokens: Set<string>[] = [];
    for (const s of relevant) {
      if (selected.length >= topK) break;
      if ((perDoc.get(s.ch.doc_id) || 0) >= config.rag.maxPerDoc) continue;
      const toks = new Set(terms(s.ch.text));
      let dup = false;
      for (const pt of pickedTokens) if (jaccard(toks, pt) > 0.85) { dup = true; break; }
      if (dup) continue;
      selected.push(s);
      perDoc.set(s.ch.doc_id, (perDoc.get(s.ch.doc_id) || 0) + 1);
      pickedTokens.push(toks);
    }
    return selected.map((s) => ({
      chunk_id: s.ch.chunk_id,
      doc_id: s.ch.doc_id,
      title: s.ch.title,
      heading: s.ch.heading,
      lang: s.ch.lang,
      score: Math.round(s.score * 10000) / 10000,
      text: s.ch.text,
      sources: s.ch.sources || [],
    }));
  }

  allSources(): string[] {
    if (!this.index) return [];
    const set = new Set<string>();
    for (const ch of this.index.chunks) for (const s of ch.sources || []) set.add(s);
    return [...set].sort();
  }

  buildContext(hits: RagHit[]): string {
    if (!hits.length) return '(База знань не дала релевантних фрагментів.)';
    return hits
      .map(
        (h, i) =>
          `<fragment ${i + 1} doc=${h.doc_id} score=${h.score}>${h.sources?.[0] ? `  Джерело: ${h.sources[0]}` : ''}\n${h.text}\n</fragment>`,
      )
      .join('\n\n');
  }
}

import { createHash } from 'crypto';

function hashFeat(term: string): number {
  // must match rag/polytech_rag/embed.py: sha256(term)[:8] as big-endian int % 2**15
  const digest = createHash('sha256').update(term, 'utf8').digest();
  const first8 = digest.subarray(0, 8);
  let v = 0n;
  for (const b of first8) v = (v << 8n) | BigInt(b);
  return Number(v % BigInt(1 << 15));
}
