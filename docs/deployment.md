# Deployment (Cloudflare Workers) та LLM-провайдери

## Preview / prod
- API worker: `website/cloudflare/worker` (`wrangler deploy --env preview` / без `--env` для prod).
- Web (Astro) worker: service-bound до API worker (`polytech-ai-web-preview…workers.dev` → `polytech-ai-api-preview…workers.dev`).
- KV namespace `polytech-kv` (`7554ee6a95094f139c6a99fd7122e2e1`) — сесії, rate-limit, OTP, PQC-ключі, RAG-індекс (`polytech-index.json`), кеш текстів офіційних PDF (`pdftext:<url>` / `pdfmeta:<url>`).

> **Увага щодо KV:** `wrangler kv …` з кореня репозиторію автоматично підхоплює `.env` (`CLOUDFLARE_API_TOKEN`) — і пише в **інший акаунт**, ніж workers.dev-деплой. Пишіть у KV через API з OAuth-credential wrangler (див. `research/tools/cache_pdfs.mjs`) або з каталогу без `.env`.

## RAG-індекс і кеш PDF
- Пер rebuild: `python3 rag/polytech_rag/cli.py ingest --kb-dir knowledge-base --index rag/index/polytech-index.json --backend hashing`, потім скопіюйте у `website/cloudflare/worker/src/polytech-index.json` і в KV (ключ `polytech-index.json`).
- Кеш PDF: `node research/tools/cache_pdfs.mjs` (скачує графіки/положення з lpnu.ua, екстрагує текст, пише в KV). Запускайте щосеместру або коли змінилися графіки.

## LLM backends
1. **Cloudflare Workers AI** (дефолт): binding `AI`, модель у `LLM_MODEL` (напр. `@cf/meta/llama-3.3-70b-instruct-fp8-fast`). Free tier: 10 000 neurons/день — після ліміту помилка `4006`.
2. **NVIDIA Build** (free tier, `https://build.nvidia.com`): OpenAI-compatible API, hosted open models.
   ```bash
   # ключ безкоштовно на https://build.nvidia.com (nvapi-...)
   wrangler secret put NVIDIA_API_KEY --env preview
   # у wrangler.toml [env.preview.vars]:
   #   LLM_BACKEND = "nvidia"
   #   NVIDIA_MODEL = "mistralai/mistral-large-4-1t-a52b"  # Mistral Large 4 (reasoning) — free on build.nvidia.com
   ```
   Без `NVIDIA_API_KEY` worker автоматично відкочується на Workers AI. Промпти йдуть до NVIDIA лише як вхід генерації відповіді (провайдер не тренується на них і не зберігає — див. privacy policy, §6).
2b. **Mistral La Plateforme** (`LLM_BACKEND="mistral"`, prod default): EU-hosted, GDPR-native, no training on API data.
   ```bash
   # key from https://console.mistral.ai -> API keys (sk-...)
   wrangler secret put MISTRAL_API_KEY --env prod
   # wrangler.toml [env.prod.vars]:
   #   LLM_BACKEND = "mistral"
   #   LLM_BASE_URL = "https://api.mistral.ai/v1"
   #   LLM_MODEL = "mistral-small-latest"   # fast+cheap; mistral-medium-latest for harder tasks
   ```
   Fallback chain on any failure: NVIDIA Build (if NVIDIA_API_KEY set) → Workers AI (AI binding).
3. **NestJS backend** (альтернативний деплой): будь-який OpenAI-compatible endpoint через
   `LLM_BASE_URL=https://integrate.api.nvidia.com/v1`, `LLM_API_KEY=nvapi-…`, `LLM_MODEL=mistralai/mistral-large-4-1t-a52b`.

## Secrets (wrangler secret put --env preview|prod)
`NVIDIA_API_KEY`, `RESEND_API` / `MAIL_WEBHOOK_URL`+`MAIL_WEBHOOK_TOKEN` (OTP-листи), `PQC_KEM_SK`/`PQC_SIG_SK` (опціонально; інакше генеруються в KV).

## Development mailing mode (devCode)
- **Development mailing mode** (`EXPOSE_DEVCODE = "true"` — локальний `wrangler dev`, preview-оточення, і наразі pre-launch prod): спочатку лист реально намагається піти через `RESEND_API` / `MAIL_WEBHOOK_URL`; якщо доставити не вдалося (немає mailer-а або він не працює, напр. Resend призупинив акаунт), код повертається у відповіді як `devCode` — так можна логінитися й тестувати чат. Коли лист доставляється — `devCode` у відповіді немає.
- **Official launch** (`EXPOSE_DEVCODE = "false"` у prod): код **ніколи** не повертається в API-відповіді. Немає mailer-а → `503`; mailer є, але лист не відправився → `502`. Лист іде лише на @lpnu.ua скриньку.
