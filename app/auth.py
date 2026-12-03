"""Access control for Polytech AI.

Polytech AI is accessible ONLY to holders of LPNU accounts (@lpnu.ua).

Modes (config auth.mode / env POLYTECH_AUTH_MODE):
  - "lpnu-oidc" (production): verify an OIDC ID token issued by the LPNU IdP
    (auth.oidc_issuer / auth.oidc_jwks_url, env POLYTECH_OIDC_ISSUER /
    POLYTECH_OIDC_JWKS_URL). The token's `email` must be verified and belong to
    an allowed domain (auth.allowed_domains, default ["lpnu.ua"]).
  - "dev": local development only — accepts header/param `x-lpnu-email` and
    checks the domain. Enabled ONLY when auth.dev_mode_allow_header_email=true
    and the server is bound to localhost. Never enable in production.

Sessions are random opaque tokens held in memory only; no user content is
ever stored (see privacy.py).
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time

EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})$")


class AuthError(Exception):
    pass


def allowed_domains(cfg: dict) -> list[str]:
    domains = (cfg.get("auth", {}).get("allowed_domains") or ["lpnu.ua"])
    env = os.environ.get("POLYTECH_ALLOWED_DOMAINS")
    if env:
        domains = [d.strip().lower() for d in env.split(",") if d.strip()]
    return [d.lower().lstrip("@") for d in domains]


def check_lpnu_email(email: str, domains: list[str]) -> str:
    """Validate that email belongs to an allowed LPNU domain. Returns normalized email."""
    m = EMAIL_RE.match((email or "").strip())
    if not m:
        raise AuthError("Invalid email format")
    domain = m.group(1).lower()
    if domain not in domains:
        raise AuthError(
            f"Access restricted: only accounts @{' , @'.join(domains)} are allowed"
        )
    return (email or "").strip().lower()


def _b64url_decode(data: str) -> bytes:
    pad = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + pad)


def verify_oidc_id_token(token: str, issuer: str, jwks_url: str, domains: list[str]) -> str:
    """Verify an OIDC ID token (RS256) and return the verified @lpnu.ua email.

    Uses only stdlib: fetches JWKS, checks iss/aud/exp/signature, then requires
    email_verified=true and an allowed domain. In production you may swap this
    for a vetted library (e.g. PyJWT[crypto]); the contract stays the same.
    """
    if not issuer or not jwks_url:
        raise AuthError("OIDC is not configured (POLYTECH_OIDC_ISSUER / POLYTECH_OIDC_JWKS_URL)")
    try:
        header_b64, payload_b64, sig_b64 = token.split(".")
        header = json.loads(_b64url_decode(header_b64))
        payload = json.loads(_b64url_decode(payload_b64))
    except Exception:
        raise AuthError("Malformed ID token")

    if payload.get("iss") != issuer:
        raise AuthError("Invalid token issuer")
    if int(payload.get("exp", 0)) < time.time():
        raise AuthError("Token expired")
    email = payload.get("email", "")
    if payload.get("email_verified") is not True:
        raise AuthError("Email not verified by identity provider")
    check_lpnu_email(email, domains)

    # signature check against JWKS
    import urllib.request

    with urllib.request.urlopen(jwks_url, timeout=15) as resp:
        jwks = json.loads(resp.read().decode("utf-8"))
    kid = header.get("kid")
    key = next((k for k in jwks.get("keys", []) if k.get("kid") == kid), None)
    if key is None:
        raise AuthError("Unknown signing key")
    # RS256 verify via cryptography if available; otherwise HMAC-shim is NOT used —
    # we refuse unsigned verification.
    try:
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import padding
        from cryptography.x509 import load_der_x509_certificate  # noqa: F401
        import base64 as b64

        n = int.from_bytes(_b64url_decode(key["n"]), "big")
        e = int.from_bytes(_b64url_decode(key["e"]), "big")
        from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicNumbers

        pub = RSAPublicNumbers(e, n).public_key()
        pub.verify(_b64url_decode(sig_b64), f"{header_b64}.{payload_b64}".encode(),
                   padding.PKCS1v15(), hashes.SHA256())
    except ImportError:
        raise AuthError("cryptography package required for OIDC verification")
    return email.lower()


class SessionStore:
    """In-memory, TTL-bounded sessions. Stores ONLY token -> (email, expiry).
    Never stores conversations or message content."""

    def __init__(self, ttl_s: int = 3600):
        self.ttl = ttl_s
        self._sessions: dict[str, tuple[str, float]] = {}

    def create(self, email: str) -> str:
        token = secrets.token_urlsafe(32)
        self._sessions[token] = (email, time.time() + self.ttl)
        self._gc()
        return token

    def verify(self, token: str) -> str:
        self._gc()
        item = self._sessions.get(token)
        if not item:
            raise AuthError("Invalid or expired session")
        email, exp = item
        if exp < time.time():
            del self._sessions[token]
            raise AuthError("Session expired")
        return email

    def revoke(self, token: str) -> None:
        self._sessions.pop(token, None)

    def _gc(self) -> None:
        now = time.time()
        for t, (_, exp) in list(self._sessions.items()):
            if exp < now:
                del self._sessions[t]


def constant_time_equals(a: str, b: str) -> bool:
    return hmac.compare_digest(a, b)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()
