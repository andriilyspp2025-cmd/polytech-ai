/**
 * Post-quantum cryptography (FIPS 203 / FIPS 204) — hybrid E2E v2 for Polytech AI.
 * Same scheme as the Cloudflare worker (see website/cloudflare/worker/src/pqc.ts):
 *   ML-KEM-768 KEM (server long-term keypair) + HKDF-SHA256(SHA-256(token)||pqSecret,
 *   salt=kemCt) → AES-256-GCM; responses signed with ML-DSA-65 over "v2|iv|tag|ct".
 * Server secret keys come from env PQC_KEM_SK / PQC_SIG_SK (b64), else are generated
 * in memory at boot (acceptable: sessions live 1 h, so key rotation is cheap).
 */
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { createHash, hkdfSync } from 'node:crypto';

export const KEM_ALG = 'ML-KEM-768';
export const SIG_ALG = 'ML-DSA-65';
export const E2E_V2_INFO = 'polytech-ai/e2e-pqc/v2';

export interface ServerKeys {
  kemPk: Uint8Array;
  kemSk: Uint8Array;
  sigPk: Uint8Array;
  sigSk: Uint8Array;
}

export const b64 = (b: Uint8Array | Buffer): string => Buffer.from(b).toString('base64');
export const unb64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));

export function generateServerKeys(): ServerKeys {
  const kem = ml_kem768.keygen();
  const sig = ml_dsa65.keygen();
  return { kemPk: kem.publicKey, kemSk: kem.secretKey, sigPk: sig.publicKey, sigSk: sig.secretKey };
}

let cached: ServerKeys | null = null;

/** Server PQC keypairs: env-provided (b64 secret keys) or generated once per process. */
export function getServerKeys(): ServerKeys {
  if (cached) return cached;
  const kemSkEnv = process.env.PQC_KEM_SK;
  const sigSkEnv = process.env.PQC_SIG_SK;
  if (kemSkEnv && sigSkEnv) {
    const kemSk = unb64(kemSkEnv);
    const sigSk = unb64(sigSkEnv);
    cached = { kemSk, sigSk, kemPk: ml_kem768.getPublicKey(kemSk), sigPk: ml_dsa65.getPublicKey(sigSk) };
  } else {
    cached = generateServerKeys();
  }
  return cached;
}

export function publicKeysJson(k: ServerKeys) {
  return { v: 2, kemAlg: KEM_ALG, sigAlg: SIG_ALG, kemPk: b64(k.kemPk), sigPk: b64(k.sigPk) };
}

/** Hybrid v2 key: HKDF-SHA256(SHA-256(token) || pqSecret, salt=kemCt, info=v2). */
export function deriveKeyV2(sessionToken: string, pqSecret: Uint8Array, kemCt: Uint8Array): Buffer {
  const ikm = Buffer.concat([createHash('sha256').update(sessionToken, 'utf8').digest(), Buffer.from(pqSecret)]);
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.from(kemCt), E2E_V2_INFO, 32));
}

export function kemDecapsulate(kemSk: Uint8Array, ctB64: string): Uint8Array {
  return ml_kem768.decapsulate(unb64(ctB64), kemSk);
}

/** Canonical string that the server signs and the client verifies. */
export function canonicalEncBlob(iv: string, tag: string, ct: string): string {
  return [E2E_V2_INFO, iv, tag, ct].join('|');
}

export function signCanonical(sigSk: Uint8Array, data: string): string {
  return b64(ml_dsa65.sign(new TextEncoder().encode(data), sigSk));
}

export function verifyCanonical(sigPkB64: string, data: string, sigB64: string): boolean {
  try {
    return ml_dsa65.verify(unb64(sigB64), new TextEncoder().encode(data), unb64(sigPkB64));
  } catch {
    return false;
  }
}
