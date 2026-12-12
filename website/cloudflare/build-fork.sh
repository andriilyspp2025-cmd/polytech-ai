#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")/../.."
export BACKEND_URL=https://polytech-ai-voice-test-api.2007andrii-lys.workers.dev

npm --prefix website/cloudflare/worker ci
npm --prefix website/frontend ci
npm --prefix website/frontend run check
npm --prefix website/frontend run build
