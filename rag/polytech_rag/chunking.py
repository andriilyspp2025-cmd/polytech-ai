"""Markdown-aware chunking with frontmatter parsing."""
from __future__ import annotations

import re
from dataclasses import dataclass, field

FRONTMATTER_RE = re.compile(r"^---\s*\n(.*?)\n---\s*\n?", re.DOTALL)
HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")


@dataclass
class Document:
    doc_id: str
    title: str
    lang: str
    topics: list[str]
    updated: str
    sources: list[str]
    body: str
    path: str


@dataclass
class Chunk:
    chunk_id: str
    doc_id: str
    title: str
    lang: str
    topics: list[str]
    sources: list[str]
    heading: str
    text: str
    start_char: int = 0
    token_set: set = field(default_factory=set)


def parse_frontmatter(raw: str, path: str) -> Document:
    m = FRONTMATTER_RE.match(raw)
    meta: dict[str, object] = {"doc_id": path, "title": path, "lang": "uk",
                               "topics": [], "updated": "", "sources": []}
    body = raw
    if m:
        body = raw[m.end():]
        for line in m.group(1).splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("- "):
                # list item belonging to the previous key
                for key in ("sources", "topics"):
                    if meta.get("_last") == key:
                        meta[key].append(line[2:].strip())
                continue
            if ":" in line:
                key, _, value = line.partition(":")
                key = key.strip()
                value = value.strip()
                if key in ("topics", "sources"):
                    meta[key] = [v.strip() for v in value.split(",") if v.strip()] if value else []
                    meta["_last"] = key
                else:
                    meta[key] = value
                    meta["_last"] = key
    meta.pop("_last", None)
    return Document(
        doc_id=str(meta.get("id") or path),
        title=str(meta.get("title") or path),
        lang=str(meta.get("lang") or "uk"),
        topics=list(meta.get("topics") or []),
        updated=str(meta.get("updated") or ""),
        sources=list(meta.get("sources") or []),
        body=body.strip(),
        path=path,
    )


def _split_sentences(text: str) -> list[str]:
    # keep sentence-ish units; Ukrainian abbreviations are rare in our KB
    parts = re.split(r"(?<=[.!?])\s+", text)
    return [p for p in parts if p.strip()]


def chunk_document(doc: Document, max_chars: int = 1200, overlap_chars: int = 220) -> list[Chunk]:
    """Split on headings first, then pack paragraphs into size-bounded chunks
    with overlap. Heading breadcrumbs are prepended to chunk text so that
    embeddings carry section context."""
    lines = doc.body.splitlines()
    sections: list[tuple[str, list[str]]] = []  # (heading_path, lines)
    heading_stack: list[str] = []
    current: list[str] = []

    def flush():
        nonlocal current
        if current:
            sections.append((" > ".join(heading_stack) if heading_stack else "", current))
            current = []

    for line in lines:
        hm = HEADING_RE.match(line.strip())
        if hm:
            flush()
            level = len(hm.group(1))
            heading_stack = heading_stack[: level - 1] + [hm.group(2).strip()]
        else:
            current.append(line)
    flush()

    chunks: list[Chunk] = []
    n = 0
    for heading_path, sec_lines in sections:
        # pack section lines into blocks
        block = ""
        for line in sec_lines:
            candidate = (block + "\n" + line).strip() if block else line.strip()
            if len(candidate) > max_chars and block:
                chunks.append(_make_chunk(doc, n, heading_path, block))
                n += 1
                # overlap: keep tail of the previous block
                block = block[-overlap_chars:] + "\n" + line.strip()
            else:
                block = candidate
        if block.strip():
            chunks.append(_make_chunk(doc, n, heading_path, block))
            n += 1
    # merge tiny trailing chunks into previous if same section
    merged: list[Chunk] = []
    for ch in chunks:
        if merged and len(ch.text) < 200 and merged[-1].heading == ch.heading:
            merged[-1].text = (merged[-1].text + "\n" + ch.text).strip()
        else:
            merged.append(ch)
    # re-id
    for i, ch in enumerate(merged):
        ch.chunk_id = f"{ch.doc_id}#{i}"
    return merged


def _make_chunk(doc: Document, n: int, heading_path: str, text: str) -> Chunk:
    text = text.strip()
    breadcrumb = f"{doc.title} > {heading_path}" if heading_path else doc.title
    return Chunk(
        chunk_id=f"{doc.doc_id}#{n}",
        doc_id=doc.doc_id,
        title=doc.title,
        lang=doc.lang,
        topics=list(doc.topics),
        sources=list(doc.sources),
        heading=heading_path,
        text=f"[{breadcrumb}]\n{text}",
        start_char=0,
    )
