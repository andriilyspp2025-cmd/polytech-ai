"""Text normalization, tokenization and a light Ukrainian/English stemmer."""
from __future__ import annotations

import re
import unicodedata

WORD_RE = re.compile(r"[^\W\d_]+(?:['’ʼ][^\W\d_]+)?", re.UNICODE)

# Conservative suffix list for Ukrainian morphology (applied only if the
# remaining stem keeps >= 4 characters, so we don't destroy short words).
_UK_SUFFIXES = sorted(
    {
        "мент", "ами", "ями", "ого", "ього", "ому", "ьому", "им", "ах", "ях",
        "ам", "ям", "ас", "яс", "ом", "ем", "ою", "єю", "ий", "ій",
        "а", "я", "е", "є", "и", "і", "о", "у", "ю",
        "ти", "ть", "ся", "сь", "но",
    },
    key=len,
    reverse=True,
)


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFC", text)
    text = text.replace("’", "'").replace("ʼ", "'")
    return text.lower()


def tokenize(text: str) -> list[str]:
    return WORD_RE.findall(normalize(text))


def stem(word: str) -> str:
    if len(word) < 6:
        return word
    for suf in _UK_SUFFIXES:
        if word.endswith(suf) and len(word) - len(suf) >= 4:
            return word[: len(word) - len(suf)]
    return word


def terms(text: str, use_stem: bool = True) -> list[str]:
    toks = tokenize(text)
    if use_stem:
        return [stem(t) for t in toks]
    return toks


def bigrams(toks: list[str]) -> list[str]:
    return [f"{a}_{b}" for a, b in zip(toks, toks[1:])]


def detect_lang(text: str) -> str:
    """Return 'uk' if the text is mostly Cyrillic, else 'en' (latin)."""
    cyr = sum(1 for ch in text if "\u0400" <= ch <= "\u04FF")
    lat = sum(1 for ch in text if "a" <= ch.lower() <= "z")
    return "uk" if cyr > lat else "en"


def jaccard(a: set, b: set) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)
