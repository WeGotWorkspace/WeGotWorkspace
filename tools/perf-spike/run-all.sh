#!/usr/bin/env bash
# Perf spike: run every pass in sequence (one at a time, so the 4 vCPUs are not shared).
# Needs: API on :9080, preview of the minified build on :4173 and of the unminified build on :4174.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
out="${SPIKE_OUT:?set SPIKE_OUT}"
lh="${SPIKE_LH_DIR:?set SPIKE_LH_DIR to a folder with lighthouse installed}"
mkdir -p "$out"
cd "$here"
export PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1
reset() { (cd ../../packages/api && php artisan wgw:e2e-reset-api-budget admin member >/dev/null); }
reset; SPIKE_PASS=timing npx playwright test measure.spec.ts --reporter=list > "$out/timing.log" 2>&1
reset; SPIKE_PASS=renders SPIKE_BASE=http://127.0.0.1:4174 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:4174 npx playwright test measure.spec.ts --reporter=list > "$out/renders.log" 2>&1
reset; node lighthouse.mjs "$lh" "$out" desktop > "$out/lh-desktop.log" 2>&1
reset; node lighthouse.mjs "$lh" "$out" mobile > "$out/lh-mobile.log" 2>&1
echo ALL-DONE >> "$out/timing.log"
