#!/usr/bin/env python3
"""Polytech AI — HTTP API (stdlib only).

Endpoints:
  GET  /health                 public liveness probe
  POST /auth/login             {id_token} or dev {email} -> {session_token}
  POST /chat                   {message, history?, lang?, k?}  (auth required)
  GET  /sources                list knowledge-base sources
  DELETE /me                   GDPR Art.17 erasure — revokes session; we store nothing
  GET  /privacy                this deployment's privacy posture (from config)

Access: ONLY @lpnu.ua accounts (see auth.py). Privacy: no query/message content
is ever logged or stored (see privacy.py); logs are aggregate only.
"""
from __future__ import annotations

import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from auth import (AuthError, SessionStore, allowed_domains, check_lpnu_email,  # noqa: E402
                  verify_oidc_id_token)
from privacy import PrivacyGate  # noqa: E402
from rag_runtime import answer, ensure_index, load_config  # noqa: E402

CFG = load_config()
GATE = PrivacyGate(CFG)
SESSIONS = SessionStore(ttl_s=CFG.get("auth", {}).get("session_ttl_s", 3600))
DOMAINS = allowed_domains(CFG)
RETRIEVER = None  # lazy init


def get_retriever():
    global RETRIEVER
    if RETRIEVER is None:
        RETRIEVER = ensure_index(CFG)
    return RETRIEVER


def authenticate(headers) -> str:
    """Return the verified @lpnu.ua email or raise AuthError."""
    authz = headers.get("Authorization", "")
    if authz.startswith("Bearer "):
        token = authz[7:].strip()
        # session token?
        try:
            return SESSIONS.verify(token)
        except AuthError:
            pass
        # OIDC ID token?
        issuer = os.environ.get("POLYTECH_OIDC_ISSUER") or CFG.get("auth", {}).get("oidc_issuer", "")
        jwks = os.environ.get("POLYTECH_OIDC_JWKS_URL") or CFG.get("auth", {}).get("oidc_jwks_url", "")
        return verify_oidc_id_token(token, issuer, jwks, DOMAINS)
    raise AuthError("Missing Authorization: Bearer <session|id_token>")


class Handler(BaseHTTPRequestHandler):
    server_version = "PolytechAI/0.1"

    # ---- helpers ------------------------------------------------------
    def _send(self, code: int, obj) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _log(self, route: str, status: int, t0: float, extra: str = "") -> None:
        # aggregate, content-free logging only
        if GATE.log_bodies or GATE.log_queries:
            return  # privacy: content logging disabled by policy default
        print(GATE.safe_log_line(route, status, (time.time() - t0) * 1000, extra), flush=True)

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length > 1_000_000:
            raise AuthError("Request too large")
        raw = self.rfile.read(length) if length else b"{}"
        return json.loads(raw.decode("utf-8") or "{}")

    def log_message(self, fmt, *args):  # silence default stderr logging of paths
        pass

    # ---- routes -------------------------------------------------------
    def do_OPTIONS(self):
        self._send(204, {})

    def do_GET(self):
        t0 = time.time()
        try:
            if self.path == "/health":
                self._send(200, {"status": "ok", "name": CFG["name"]})
                self._log("GET /health", 200, t0)
            elif self.path == "/privacy":
                self._send(200, {
                    "data_collected": ["@lpnu.ua email (access control only, in-memory session)"],
                    "conversations_stored": GATE.store_conversations,
                    "queries_logged": GATE.log_queries,
                    "retention_days": GATE.retention_days,
                    "pii_scrubbed_in_logs": GATE.scrub,
                    "allowed_domains": DOMAINS,
                    "erasure": "DELETE /me (nothing is persisted; session revoked)",
                    "notes": "GDPR / Закон України «Про захист персональних даних»: "
                             "data minimization, no profiling, anonymity by default.",
                })
                self._log("GET /privacy", 200, t0)
            elif self.path == "/sources":
                r = get_retriever()
                srcs = sorted({s for ch in r.store.chunks for s in ch.get("sources", [])})
                self._send(200, {"sources": srcs})
                self._log("GET /sources", 200, t0)
            else:
                self._send(404, {"error": "not found"})
        except Exception as e:
            self._send(500, {"error": str(e)})
            self._log("GET " + self.path, 500, t0)

    def do_DELETE(self):
        t0 = time.time()
        try:
            email = authenticate(self.headers)
            authz = self.headers.get("Authorization", "")[7:]
            SESSIONS.revoke(authz)
            # GDPR Art. 17: we persist nothing about users, so erasure is complete
            # by design; we also revoke the session.
            self._send(204, {"deleted": True, "email": email,
                             "note": "No stored data existed; session revoked."})
            self._log("DELETE /me", 204, t0)
        except AuthError as e:
            self._send(401, {"error": str(e)})
            self._log("DELETE /me", 401, t0)

    def do_POST(self):
        t0 = time.time()
        try:
            if self.path == "/auth/login":
                body = self._body()
                if "id_token" in body:
                    issuer = os.environ.get("POLYTECH_OIDC_ISSUER") or CFG.get("auth", {}).get("oidc_issuer", "")
                    jwks = os.environ.get("POLYTECH_OIDC_JWKS_URL") or CFG.get("auth", {}).get("oidc_jwks_url", "")
                    email = verify_oidc_id_token(body["id_token"], issuer, jwks, DOMAINS)
                elif "email" in body and CFG.get("auth", {}).get("dev_mode_allow_header_email") \
                        and CFG.get("server", {}).get("host") in ("127.0.0.1", "localhost"):
                    email = check_lpnu_email(body["email"], DOMAINS)
                else:
                    raise AuthError("Provide id_token (OIDC) or run dev mode for email login")
                token = SESSIONS.create(email)
                self._send(200, {"session_token": token, "email": email, "ttl_s": SESSIONS.ttl})
                self._log("POST /auth/login", 200, t0)
                return

            if self.path == "/chat":
                authenticate(self.headers)
                body = self._body()
                msg = (body.get("message") or "").strip()
                if not msg:
                    self._send(400, {"error": "message is required"})
                    return
                res = answer(CFG, get_retriever(), msg,
                             lang=body.get("lang"), k=body.get("k"),
                             mock=bool(body.get("mock")),
                             history=body.get("history"))
                self._send(200, res)
                self._log("POST /chat", 200, t0)
                return

            self._send(404, {"error": "not found"})
        except AuthError as e:
            self._send(401, {"error": str(e)})
            self._log(self.path, 401, t0)
        except Exception as e:
            self._send(500, {"error": str(e)})
            self._log(self.path, 500, t0)


def main() -> None:
    host = os.environ.get("POLYTECH_HOST") or CFG.get("server", {}).get("host", "127.0.0.1")
    port = int(os.environ.get("POLYTECH_PORT") or CFG.get("server", {}).get("port", 8080))
    get_retriever()
    print(f"[polytech-ai] serving on http://{host}:{port}  (access: @{' , @'.join(DOMAINS)} only)")
    print(f"[privacy] conversations_stored={GATE.store_conversations} retention_days={GATE.retention_days}")
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()
