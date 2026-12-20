#!/usr/bin/env bash
# Starts the smoke Worker under local workerd (wrangler dev), checks that the
# Worker Loader engine catches a mistyped work_code and passes a valid app,
# prints warm p50/p95, then stops. Local only; nothing is deployed.
set -euo pipefail
cd "$(dirname "$0")"
test -f ../../public/static/vendor/tsrs/tsrs.wasm || { echo "run npm run build:vendor first" >&2; exit 1; }
PORT="${PORT:-8799}"
setsid npx wrangler dev --config wrangler.jsonc --port "$PORT" > /tmp/tsrs-workerd-smoke.log 2>&1 &
PID=$!
# wrangler spawns workerd children; stop the whole process group.
trap 'kill -- -$PID 2>/dev/null || kill $PID 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do curl -sf "localhost:$PORT" -o /dev/null && break; sleep 1; done
OUT="$(curl -sf "localhost:$PORT")"
echo "$OUT"
node -e '
const r = JSON.parse(process.argv[1]);
const ok = r.broken.status === "failed" && r.broken.blocked && r.broken.diagnostics[0].code === 2339
  && r.valid.status === "passed" && !r.warmFail;
console.log(ok ? `PASS workerd loader engine warm p50=${r.warm.p50}ms p95=${r.warm.p95}ms` : "FAIL");
process.exit(ok ? 0 : 1);' "$OUT"
