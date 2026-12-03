# Cloudflare development & deployment strategy — Polytech AI

Goal: run the whole student assistant on Cloudflare with **maximum privacy**
(prompts stay inside Cloudflare where possible), `@lpnu.ua`-only access, and a
clean dev → preview → prod flow driven by `wrangler`.

## Target architecture

```
student (@lpnu.ua, via Cloudflare Access)
   │  HTTPS (TLS 1.3, HSTS) — free on Cloudflare
   ▼
Astro frontend  ──►  Workers (SSR via @astrojs/cloudflare)        [website/frontend, adapter swapped]
   │  httpOnly session cookie (Secure, SameSite=Lax)
   │  E2E-encrypted prompts (AES-256-GCM, HKDF(sessionToken)) — ciphertext only in transit/storage
   ▼
API Worker (Hono) ──►  RAG: index JSON in R2 (or bundled asset) + in-Worker hybrid retrieval
   │                 LLM: Workers AI binding (env.AI) — prompts never leave Cloudflare
   │                 fallback: self-hosted OpenAI-compatible endpoint over TLS
   ▼
Postgres: Neon serverless Postgres + Hyperdrive (connection pooling, TLS)
          (TypeORM keeps working unchanged — Hyperdrive exposes a normal pg endpoint)
Rate limiting & sessions: Cloudflare KV (or Durable Objects for strict limits)
AuthN: Cloudflare Access in front of the app, policy: allow only emails ending @lpnu.ua
       (LPNU IdP: Microsoft Entra / Google Workspace). Backend additionally verifies
       the Access JWT (CF-Applied header via JWT validation with Access public keys).
Secrets: wrangler secret / vars (never in git)
```

## Environments

| env | how | data |
|---|---|---|
| local dev | `wrangler dev` (miniflare) + local Postgres + `LLM_MOCK=1` | local only |
| preview | `wrangler deploy --env preview` on every PR (GitHub Actions) | Neon **branch per PR** |
| staging | `develop` merge → `wrangler deploy --env staging` | Neon branch `staging` |
| prod | tag/release → `wrangler deploy --env prod` on custom domain `polytech-ai.lpnu.ua` | Neon `main`, Hyperdrive pool |

## Branching / CI flow

- Feature branches → PRs into `develop` (repo rule: never push `main`).
- On PR: `npm run build` (Astro) + `wrangler deploy --env preview --name polytech-ai-pr-<n>` → comment the `*.workers.dev` URL on the PR.
- On merge to `develop`: deploy staging. On release tag: deploy prod behind Cloudflare Access.

## Data & privacy mapping

- **Postgres (Neon + Hyperdrive)**: users (email only), sessions (SHA-256 hashes), consented history (ciphertext only), aggregate audit log. `retention=0` default stands.
- **RAG index**: `rag/index/polytech-index.json` uploaded to R2 bucket `polytech-kb` (`wrangler r2 object put`), versioned per release.
- **E2E prompts**: unchanged — browser encrypts with HKDF(session token); the Worker decrypts in memory for the LLM call only. With Workers AI as the LLM, plaintext never leaves Cloudflare.
- **GDPR**: `DELETE /auth/me` erases rows; R2/KV hold no personal data; Access logs are Cloudflare-side, configurable retention.

## Security baseline (already in code, verified by Sunfire review)

TLS+HSTS, CSP/`frame-ancestors 'none'`/nosniff/referrer-policy headers, rate limits
(KV-backed in prod), OIDC aud/iss/exp + JWKS cache, SHA-256 session hashes, dev login
loopback-only, no default credentials, DB not exposed, E2E-encrypted prompts,
consent-gated history stored as ciphertext, aggregate-only audit log.

## Commands

```bash
npm i -D wrangler hono
npx wrangler login            # once (you already have wrangler set up)
npx wrangler dev              # local, miniflare
npx wrangler deploy --dry-run # build check without uploading
npx wrangler deploy           # test deploy to *.workers.dev
npx wrangler secret put X     # secrets
npx wrangler r2 object put polytech-kb/index.json --file ../rag/index/polytech-index.json
```

See `worker/` for a minimal deployable API Worker used for the test deployment.

## Deployment status (2026-12-03) — BOTH LIVE

- **Website (Astro on Workers):** `https://polytech-ai-web.aleksandrukzakhar.workers.dev`
- **API worker:** `https://polytech-ai-api.aleksandrukzakhar.workers.dev`
- The website calls the API through a **service binding** (`[[services]] binding="API" service="polytech-ai-api"` in `website/frontend/wrangler.toml`) — public worker-to-worker fetch is blocked by the edge (error 1042). `BACKEND_URL` stays as fallback for non-Cloudflare hosting.
- Deployed with `wrangler deploy` + account API token (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` in the gitignored root `.env`). Frontend `BACKEND_URL` is baked at build time.
- Verified live on the website: gmail login rejected (@lpnu.ua only), login → httpOnly Secure cookie + sessionStorage token, chat page, HTMX chat with RAG sources from lpnu.ua, **E2E-encrypted prompt round-trip**, security headers (HSTS/CSP/XFO), privacy page.
- API worker verified live: /health (RAG 89 chunks), 401s, rate-limit 429, E2E chat.
- R2 bucket `polytech-kb` still dashboard-disabled (error 10042) — KB index is bundled in the worker instead.

## Test deployment (done 2026-12-02)

- `npx wrangler deploy --dry-run` — build passes, bindings resolve.
- `npx wrangler dev --local --port 8787` (miniflare, same runtime) — verified:
  `/health` (RAG 89 chunks), `/privacy`, gmail login → 401, `@lpnu.ua` login → token,
  `/chat` without token → 401, `/chat` RAG+mock answer with lpnu.ua sources,
  **E2E-encrypted prompt round-trip** (HKDF+AES-256-GCM), secure headers present.
- Public `*.workers.dev` deploy needs a one-time subdomain registration in the
  Cloudflare dashboard (OAuth tokens can't call that endpoint): then
  `npx wrangler deploy` works as-is. R2 bucket `polytech-kb` likewise needs the
  dashboard opt-in; until then the worker bundles `src/polytech-index.json`.
- KV namespace `polytech-kv` created (id in `worker/wrangler.toml`) — used for
  rate limiting and sessions in dev/prod.
