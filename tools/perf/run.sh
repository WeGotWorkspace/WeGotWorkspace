#!/usr/bin/env bash
# Perf harness, one command (#3276): build, boot, seed, measure, summarise.
#
#   pnpm run perf                      # everything, 5 runs per page
#   PERF_RUNS=1 PERF_PAGES=home,tasks pnpm run perf
#
# Needs a dev install (`php packages/api/artisan wgw:dev-install`, see README.md). Reuses an API
# already answering on :9080, otherwise starts one. The seed runs once per dev install (marker:
# wgw-content/perf-seed.json); a fresh install reseeds. Results: $PERF_OUT (default
# tools/perf/results/latest): seed.json, lighthouse/, ready/, renders/, summary.md, summary.json.
#
# Env: PERF_OUT, PERF_RUNS (5), PERF_PAGES (comma list, see pages.mjs), PERF_SKIP_BUILD=1,
# PERF_LIGHTHOUSE=0 / PERF_READY=0 (skip a runner), PERF_CHROME (Chromium binary; default the one
# Playwright installs), PERF_IMAP_HOST (test Dovecot, enables the Mail page), PERF_CHECK=gate (exit 1
# when a page fails its floor or ceiling; default `report`, never fails; `0` skips the check).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
OUT="${PERF_OUT:-$ROOT/tools/perf/results/latest}"
API_URL="${WGW_E2E_API_URL:-http://127.0.0.1:9080}"
PREVIEW_PORT="${PERF_PREVIEW_PORT:-4173}"
FRONT_PORT="${PERF_FRONT_PORT:-4180}"
CONTENT_DIR="$ROOT/apps/wegotworkspace/wgw-content"
SEED_MARKER="$CONTENT_DIR/perf-seed.json"
export PERF_BASE="http://127.0.0.1:$FRONT_PORT"
mkdir -p "$OUT"
LOGS="$OUT/logs"
mkdir -p "$LOGS"

PIDS=()
cleanup() {
  local status=$?
  set +e # a server that already stopped is not an error, and must not change the exit status
  for pid in "${PIDS[@]:-}"; do
    [ -n "$pid" ] || continue
    pkill -TERM -P "$pid" 2>/dev/null
    kill "$pid" 2>/dev/null
  done
  exit "$status"
}
trap cleanup EXIT INT TERM

wait_for() { # url, seconds
  local end=$((SECONDS + $2))
  until curl -fsS -o /dev/null "$1"; do
    [ $SECONDS -ge $end ] && { echo "perf: $1 did not answer within $2 s" >&2; return 1; }
    sleep 1
  done
}

if [ ! -f packages/api/.env ]; then
  echo "perf: no packages/api/.env; run the dev install first (tools/perf/README.md)" >&2
  exit 2
fi

if [ -n "${PERF_IMAP_HOST:-}" ] && ! grep -q '^WGW_IMIP_ALLOW_PRIVATE_HOSTS=true' packages/api/.env; then
  # The test Dovecot listens on a private address; Mail refuses those unless this is set.
  echo "perf: adding WGW_IMIP_ALLOW_PRIVATE_HOSTS=true to packages/api/.env (needed for the test Dovecot; remove it by hand if you do not want it)"
  echo "WGW_IMIP_ALLOW_PRIVATE_HOSTS=true" >>packages/api/.env
fi

if [ "${PERF_LIGHTHOUSE:-1}" != "0" ] && [ ! -d tools/perf/node_modules/lighthouse ]; then
  echo "perf: installing the pinned Lighthouse (tools/perf/package-lock.json)"
  npm ci --ignore-scripts --no-audit --no-fund --prefix tools/perf >"$LOGS/npm.log" 2>&1
fi

if [ "${PERF_SKIP_BUILD:-0}" != "1" ]; then
  echo "perf: building the apps (production, live API)"
  VITE_WGW_USE_LIVE_API=1 VITE_WGW_API_BASE_URL=/api/v1 \
    pnpm exec turbo run build --filter=@wgw/openapi-types --filter=@wgw/apps >"$LOGS/build.log" 2>&1
fi

if ! curl -fsS -o /dev/null "$API_URL/api/v1/health"; then
  echo "perf: starting the API on $API_URL (4 PHP workers)"
  # Four workers: the built-in server is single-threaded otherwise and serialises every parallel request.
  (cd packages/api && PHP_CLI_SERVER_WORKERS=4 WGW_DISABLE_LOGIN_THROTTLE=1 exec bash scripts/dev-php-server.sh) >"$LOGS/api.log" 2>&1 &
  PIDS+=($!)
  wait_for "$API_URL/api/v1/health" 120
fi

if [ -f "$SEED_MARKER" ]; then
  echo "perf: seed already on this dev install ($SEED_MARKER)"
  cp "$SEED_MARKER" "$OUT/seed.json"
else
  if [ -n "${PERF_IMAP_HOST:-}" ]; then
    echo "perf: filling the test mailbox"
    WGW_DEV_IMAP_HOST="$PERF_IMAP_HOST" php packages/api/scripts/seed-dev-big-mailbox.php alice@example.test alice-imap-test 2000 30
  fi
  echo "perf: seeding"
  node tools/perf/seed.mjs "$OUT"
  cp "$OUT/seed.json" "$SEED_MARKER"
fi

echo "perf: serving the build on :$PREVIEW_PORT behind the gzip front on :$FRONT_PORT"
(cd packages/apps && WGW_PROXY_TARGET="$API_URL" exec pnpm exec vite preview --port "$PREVIEW_PORT" --host 127.0.0.1 --strictPort) >"$LOGS/preview.log" 2>&1 &
PIDS+=($!)
node tools/perf/serve-gzip.mjs "$FRONT_PORT" "http://127.0.0.1:$PREVIEW_PORT" >"$LOGS/front.log" 2>&1 &
PIDS+=($!)
wait_for "$PERF_BASE/login" 60

[ "${PERF_READY:-1}" != "0" ] && node tools/perf/ready-run.mjs "$OUT"
[ "${PERF_LIGHTHOUSE:-1}" != "0" ] && node tools/perf/lighthouse-run.mjs "$OUT"

case "${PERF_CHECK:-report}" in
  0) ;; # CI: the report job checks the merged results of both runners.
  gate) node tools/perf/budget.mjs check "$OUT" --gate ;;
  *) node tools/perf/budget.mjs check "$OUT" --report-only ;;
esac
