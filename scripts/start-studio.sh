#!/usr/bin/env bash
set -euo pipefail

export WORKER_INPUT_ALLOWLIST="${WORKER_INPUT_ALLOWLIST:-/var/lib/faceless-studio/inputs}"
export WORKER_OUTPUT_ROOT="${WORKER_OUTPUT_ROOT:-/var/lib/faceless-studio/exports}"
STUDIO_ACCESS_PASSWORD="${STUDIO_ACCESS_PASSWORD:-}"
if [[ -z "${REDIS_URL:-}" || ${#STUDIO_ACCESS_PASSWORD} -lt 16 ]]; then
  echo 'Configure REDIS_URL and STUDIO_ACCESS_PASSWORD (at least 16 characters).' >&2
  exit 1
fi
input_root="${WORKER_INPUT_ALLOWLIST%%,*}"
mkdir -p "$input_root" "$WORKER_OUTPUT_ROOT"
if [[ "$EUID" -eq 0 && -x /usr/sbin/gosu ]]; then
  chown studio:studio "$input_root" "$WORKER_OUTPUT_ROOT"
  exec gosu studio bash "$0"
fi
# The operator enables vault loading only after an approved pairing. Pass the
# credential in process memory, never as a command-line argument or shell output.
if [[ "${OPENAI_USE_STUDIO_KEY:-}" == "1" && -z "${OPENAI_API_KEY:-}" && "${STUDIO_VAULT_BOOT:-}" != "done" ]]; then
  exec node --import tsx src/runner/studio-vault.ts
fi
if [[ -n "${DATABASE_URL:-}" ]]; then
  node node_modules/prisma/build/index.js migrate deploy
fi

node --import tsx src/runner/index.ts &
worker=$!
node node_modules/next/dist/bin/next start --hostname "${STUDIO_BIND_HOST:-0.0.0.0}" &
web=$!

shutdown() {
  kill -TERM "$web" "$worker" 2>/dev/null || true
  wait "$web" "$worker" 2>/dev/null || true
}
trap shutdown EXIT
trap 'exit 0' INT TERM
if [[ "${STUDIO_VERIFY_BOOT:-0}" == "1" ]]; then
  node scripts/check-render-service.mjs &
  check=$!
  trap 'kill -TERM "$check" 2>/dev/null || true; shutdown' EXIT
fi
wait -n "$worker" "$web"
