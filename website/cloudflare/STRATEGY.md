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

## Deployment status (2026-12-03) — LIVE

- **Public URL:** `https://polytech-ai-api.aleksandrukzakhar.workers.dev` (version id `758ffc55-…`), deployed with `wrangler deploy` using an account API token.
- Verified against the live URL: `/health` (RAG 89 chunks), `/privacy`, HSTS/nosniff/X-Frame-Options headers, gmail login → 401, `@lpnu.ua` login → session, `/chat` without token → 401, `/chat` RAG answer with lpnu.ua sources + `kb_search` tool trace, **E2E-encrypted prompt round-trip** (HKDF-SHA256(session) + AES-256-GCM), rate limit → 429 after quota.
- KV namespace `polytech-kv` created (id in `worker/wrangler.toml`) — backs rate limiting and sessions.
- R2 bucket `polytech-kb` not enabled on the account (dashboard opt-in, error 10042) — the worker bundles `src/polytech-index.json`, so R2 is optional; enable later and uncomment the `KB` binding.
- LLM on the worker: `MOCK=1` for the test deploy (no AI billing); set `MOCK=0` and `LLM_MODEL=@cf/meta/llama-3.3-70b-instruct-fp8-fast` for real inference on Workers AI.

## Test deployment history

- `npx wrangler deploy --dry-run` — build passes, bindings resolve.
- `npx wrangler dev --local --port 8787` (miniflare) — full e2e green before the public deploy.
- Note: registering a *custom* workers.dev subdomain is dashboard-only; the account's default `<user>.workers.dev` subdomain worked directly with the API token.
