"""Privacy by design for Polytech AI (GDPR / Закон України «Про захист
персональних даних»).

Core commitments implemented here:
  1. DATA MINIMIZATION — we never log or store message content; the only
     personal datum ever held is the @lpnu.ua email used for access, and only
     as an in-memory session (retention_days = 0 by default).
  2. NO PROFILING — conversations are not stored, not used for training, not
     shared; analytics counters are aggregate only.
  3. PII SCRUBBING — anything that could reach a log passes through
     scrub_pii() first (emails, phones, ІПН, passport numbers, card numbers).
  4. RIGHT TO ERASURE — since nothing is persisted, DELETE /me is a no-op that
     additionally revokes the session; documented for GDPR Art. 17.
  5. ANONYMITY — users may interact under any display name; the assistant must
     never reveal, correlate or guess other users' identities.
"""
from __future__ import annotations

import re

PII_PATTERNS = [
    (re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.]+\b"), "[email]"),
    (re.compile(r"\b(UA)?\d{2}\s?[A-Z]{2}\d{6}\b"), "[passport]"),          # UA passport
    (re.compile(r"\b\d{10}\b"), "[ipn]"),                                   # ІПН
    (re.compile(r"\+?\d[\d\s().-]{8,}\d"), "[phone]"),
    (re.compile(r"\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b"), "[card]"),
    (re.compile(r"\b\d{2}\.\d{2}\.\d{4}\b"), "[date]"),
]


def scrub_pii(text: str) -> str:
    """Replace anything resembling personal data with placeholders."""
    out = text
    for rx, repl in PII_PATTERNS:
        out = rx.sub(repl, out)
    return out


class PrivacyGate:
    """Decides what may be logged, according to config.privacy."""

    def __init__(self, cfg: dict):
        p = cfg.get("privacy", {})
        self.log_queries = bool(p.get("log_queries", False))
        self.log_bodies = bool(p.get("log_bodies", False))
        self.scrub = bool(p.get("scrub_pii_in_logs", True))
        self.retention_days = int(p.get("retention_days", 0))
        self.store_conversations = bool(p.get("store_conversations", False))

    def safe_log_line(self, route: str, status: int, latency_ms: float, extra: str = "") -> str:
        """Aggregate, content-free log line. Never includes user text."""
        line = f"route={route} status={status} latency_ms={latency_ms:.0f}"
        if extra:
            line += " " + (scrub_pii(extra) if self.scrub else extra)
        return line

    def may_log_query(self) -> bool:
        return self.log_queries
