#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")/../.."
(
  cd website/cloudflare/worker
  node node_modules/wrangler/bin/wrangler.js deploy --env fork --keep-vars "$@"
)
(
  cd website/frontend
  node ../cloudflare/worker/node_modules/wrangler/bin/wrangler.js deploy --env fork --keep-vars "$@"
)
