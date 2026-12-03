import * as path from 'path';

/** Central env-driven configuration. */
export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  frontendOrigin: process.env.FRONTEND_ORIGIN || 'http://localhost:4321',

  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    username: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'polytech_ai',
    // safe default: schema auto-sync ONLY in explicit dev, never in production
    synchronize: process.env.DB_SYNCHRONIZE === 'true' || (process.env.DB_SYNCHRONIZE !== 'false' && (process.env.NODE_ENV || 'development') !== 'production'),
  },

  auth: {
    /** Production: verify OIDC id_token from the LPNU IdP. Dev: allow email login on localhost. */
    mode: process.env.AUTH_MODE || 'lpnu-oidc',
    allowedDomains: (process.env.ALLOWED_DOMAINS || 'lpnu.ua').split(',').map((d) => d.trim().toLowerCase().replace(/^@/, '')),
    oidcIssuer: process.env.OIDC_ISSUER || '',
    oidcJwksUrl: process.env.OIDC_JWKS_URL || '',
    oidcAudience: process.env.OIDC_AUDIENCE || '', // client_id — checked when set
    devModeAllowEmail: process.env.AUTH_DEV_MODE === 'true',
    sessionTtlSec: parseInt(process.env.SESSION_TTL_SEC || '3600', 10),
    loginRateLimit: parseInt(process.env.LOGIN_RATE_LIMIT || '10', 10), // per min per IP
    chatRateLimit: parseInt(process.env.CHAT_RATE_LIMIT || '60', 10),   // per min per IP
  },

  e2e: {
    /** When true, /chat rejects plaintext messages — only encrypted prompts accepted. */
    enforce: process.env.E2E_ENFORCE === 'true',
    /** When true, /chat additionally requires the post-quantum v2 envelope (pqc + enc). */
    pqcEnforce: process.env.E2E_PQC_ENFORCE === 'true',
  },

  llm: {
    baseUrl: process.env.LLM_BASE_URL || 'http://localhost:11434/v1',
    apiKey: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || 'llama3.1',
    temperature: parseFloat(process.env.LLM_TEMPERATURE || '0.3'),
    maxTokens: parseInt(process.env.LLM_MAX_TOKENS || '2048', 10),
    timeoutMs: parseInt(process.env.LLM_TIMEOUT_MS || '120000', 10),
    mock: process.env.LLM_MOCK === '1',
  },

  rag: {
    indexPath: process.env.POLYTECH_INDEX_PATH || path.resolve(__dirname, '../../../rag/index/polytech-index.json'),
    promptsDir: process.env.POLYTECH_PROMPTS_DIR || path.resolve(__dirname, '../../../prompts'),
    topK: parseInt(process.env.RAG_TOP_K || '6', 10),
    maxPerDoc: parseInt(process.env.RAG_MAX_PER_DOC || '2', 10),
    denseWeight: parseFloat(process.env.RAG_DENSE_WEIGHT || '0.55'),
    bm25Weight: parseFloat(process.env.RAG_BM25_WEIGHT || '0.45'),
    minScore: parseFloat(process.env.RAG_MIN_SCORE || '0.02'),
  },

  privacy: {
    retentionDays: parseInt(process.env.RETENTION_DAYS || '0', 10),
    logBodies: process.env.LOG_BODIES === 'true',
    logQueries: process.env.LOG_QUERIES === 'true',
  },
};

export const REPO_ROOT = path.resolve(__dirname, '../../..');
