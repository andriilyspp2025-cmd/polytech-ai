# Post-quantum cryptography in Polytech AI

Status: **hybrid PQC E2E v2 implemented and live** (frontend + Cloudflare worker + Nest backend).
Everything classical that remains is deliberate — see "What stays classical and why" below.

## The scheme ("polytech-ai/e2e-pqc/v2")

Server long-term keypairs (FIPS 203 / FIPS 204, via `@noble/post-quantum` — pure TS, identical code in browser, worker, backend):

- **ML-KEM-768** KEM keypair — public key served at `GET /pqc/keys` (`kemPk`); secret key stays server-side (worker: KV `pqc:kem:sk` or env `PQC_KEM_SK`; backend: env `PQC_KEM_SK` or in-memory per boot).
- **ML-DSA-65** signature keypair — public key at `GET /pqc/keys` (`sigPk`); secret key likewise (`pqc:sig:sk` / `PQC_SIG_SK`).

Per message (client → server):

1. Client encapsulates to `kemPk`: `(kemCt, pqSecret) = ML-KEM-768.Encapsulate(kemPk)` (~1.1 KB ciphertext).
2. E2E key = `HKDF-SHA256( ikm = SHA-256(sessionToken) ‖ pqSecret, salt = kemCt, info = "polytech-ai/e2e-pqc/v2" )` → AES-256-GCM key.
3. Prompt encrypted as AES-256-GCM blob `enc`; request = `{ enc, pqc: { alg: "ML-KEM-768", ct: kemCt } }`.

Server → client: decapsulates with `kemSk`, derives the same key, answers encrypted, and signs the
canonical ciphertext `"v2|iv|tag|ct"` with ML-DSA-65 → `{ v: 2, enc, sig, sigAlg: "ML-DSA-65" }`.
The browser verifies the signature **before** decrypting (tamper-proof, quantum-safe authenticity).

Hybrid security: confidentiality holds if **either** ML-KEM-768 (quantum) **or** AES-256-GCM/HKDF (classical) holds.
"Harvest now, decrypt later" does not work against the ML-KEM layer.

Transport: TLS 1.3 with Cloudflare's hybrid post-quantum key exchange (X25519Kyber768) on the edge.

Backward compatibility: v1 (`HKDF-SHA256(sessionToken)` → AES-256-GCM, unsigned) is still accepted unless
`E2E_PQC_ENFORCE=true` (worker var / backend env). Set it in prod once all clients are on v2.
`E2E_ENFORCE=true` (any encryption required) still applies to the plaintext path.

## What stays classical, and why

- **SHA-256 hashing of session tokens and OTP codes.** Tokens are 256-bit random → Grover gives at most
  2^128 security, fine. OTP codes are 6 digits, but they are one-time, 10-minute TTL, rate-limited (5/min),
  and stored hashed — quantum speedup is irrelevant at 10^6 with that budget.
- **AES-256-GCM for payload encryption** — kept *inside* the hybrid KDF (defence in depth); ML-KEM carries
  the quantum resistance.
- **OIDC RS256 for the LPNU IdP login** — the IdP is external; we mitigate with short session TTL (1 h),
  domain allow-list, and the fact that message content never depends on the JWT (E2E key derives from the
  session token + ML-KEM). Recommend the university IdP migrate to ES256/ML-DSA.

## Key rotation

Worker: delete KV keys `pqc:kem:sk` / `pqc:sig:sk` (or set new `PQC_KEM_SK` / `PQC_SIG_SK` env) → new keys on
next request; clients fetch `/pqc/keys` per page load, so they follow automatically. In-flight encrypted
history is unreadable after rotation (acceptable: sessions live 1 h; retention is 0 anyway).
Backend: restart with new env keys, or let it generate fresh in-memory keys per boot.

## Tests

- `website/backend/test/pqc.mjs` — 8 checks: keys endpoint, v2 round-trip, ML-DSA-65 verify, tamper rejection,
  wrong-key 400, signed off-topic decline, v1 fallback. Run with the backend up: `node test/pqc.mjs`.
- Live-verified against the preview worker (`polytech-ai-api-preview`) with a Node noble client:
  encaps/decaps + hybrid key + signed responses all OK on the Workers runtime.
- Regression: `test/smoke.mjs` 10/10, `test/e2e-enc.mjs` 8/8.
