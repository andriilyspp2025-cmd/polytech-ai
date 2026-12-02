# Polytech AI — website (Astro + HTMX frontend, NestJS + PostgreSQL backend)

Lightweight student-facing website for **Polytech AI**:

- **Frontend** — [Astro](https://astro.build) (SSR, Node adapter) + [HTMX](https://htmx.org): server-rendered pages, HTML-fragment chat, no React/Vue, minimal JS. Pages: landing `/`, `/login`, `/chat`, `/privacy`.
- **Backend** — [NestJS](https://nestjs.com) + [TypeORM](https://typeorm.io) + **PostgreSQL**: auth, agentic chat (tool-use loop over an OpenAI-compatible LLM), RAG over the LPNU knowledge base (JSON index built by `python3 -m rag.polytech_rag ingest` from the repo root).
- **Agentic capabilities** — the assistant runs a tool loop (`kb_search`, `official_links`, `current_datetime`) against the RAG index before answering; tool traces are returned with each answer.
- **Access** — only `@lpnu.ua` accounts: OIDC ID-token verification (RS256, JWKS) in production; email+domain dev login only on localhost (`AUTH_DEV_MODE=true`).
- **Privacy by design** — conversations are NOT stored by default (`retention=0`); persistence requires explicit opt-in (`saveHistory`); audit log is aggregate-only (route/status/latency); `DELETE /auth/me` = full GDPR erasure; sessions stored as SHA-256 hashes only.

## Run locally

```bash
# 0. From repo root: build the RAG index once
python3 -m rag.polytech_rag ingest

# 1. Postgres (local) — or: docker compose up postgres
createdb polytech_ai   # or your preferred way

# 2. Backend
cd website/backend
cp ../.env.example .env   # adjust DB_* / LLM_*
npm install
npm run build
AUTH_DEV_MODE=true LLM_MOCK=1 DB_HOST=127.0.0.1 DB_USER=$USER DB_NAME=polytech_ai npm start
# -> http://localhost:3000/health

# 3. Frontend
cd ../frontend
npm install
BACKEND_URL=http://localhost:3000 npm run dev
# -> http://localhost:4321
```

Smoke test (backend up, `LLM_MOCK=1`):

```bash
cd website/backend && node test/smoke.mjs
```

## Run with Docker

```bash
cd website
# build RAG index at repo root first (see above)
docker compose up --build
# frontend: http://localhost:4321   backend: http://localhost:3000
```

## API

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/health` | no | liveness + RAG stats |
| GET | `/sources` | no | official KB source URLs |
| GET | `/privacy` | no | this deployment's privacy posture |
| POST | `/auth/login` | no | `{email}` (dev) or `{idToken}` (OIDC) → `{sessionToken}`; @lpnu.ua only |
| POST | `/auth/logout` | yes | revoke session |
| DELETE | `/auth/me` | yes | GDPR Art. 17 erasure |
| POST | `/chat` | yes | `{message, history?, lang?}` → `{answer, sources, toolCalls, lang}` |
| GET | `/chat/history` | yes | saved conversations (only if user opted in) |
| POST | `/chat/settings` | yes | `{saveHistory: boolean}` — consent switch |

Frontend proxies: `POST /api/login`, `POST /api/logout`, `POST /api/chat` (HTMX, returns HTML fragment; session in httpOnly cookie).

## Layout

```
website/
  docker-compose.yml     postgres + backend + frontend
  .env.example
  backend/               NestJS + TypeORM (src: auth, chat, agent, rag, health, common)
    test/smoke.mjs       e2e smoke (auth allow/deny, chat, RAG sources, GDPR delete)
  frontend/              Astro + HTMX (src: pages, pages/api, layouts, components, styles)
```

Env vars: see `.env.example`. The RAG index path (`POLYTECH_INDEX_PATH`) and prompts dir (`POLYTECH_PROMPTS_DIR`) point at the repo-root artifacts by default.
