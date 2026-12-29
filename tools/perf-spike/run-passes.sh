#!/usr/bin/env bash
# Re-measure (#3263): the timing pass and the render pass only, one after the other.
# Needs: API on :9080, preview of the minified build on $SPIKE_PORT_MIN (default 4173)
# and of the unminified build on $SPIKE_PORT_NOMIN (default 4174).
set -u
here="$(cd "$(dirname "$0")" && pwd)"
out="${SPIKE_OUT:?set SPIKE_OUT}"
min="${SPIKE_PORT_MIN:-4173}"
nomin="${SPIKE_PORT_NOMIN:-4174}"
mkdir -p "$out"
cd "$here"
export PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1
reset() { (cd ../../packages/api && php artisan wgw:e2e-reset-api-budget admin member >/dev/null); }
reset; SPIKE_PASS=timing SPIKE_BASE=http://127.0.0.1:$min WGW_APPS_E2E_BASE_URL=http://127.0.0.1:$min npx playwright test measure.spec.ts --reporter=list > "$out/timing.log" 2>&1
reset; SPIKE_PASS=renders SPIKE_BASE=http://127.0.0.1:$nomin WGW_APPS_E2E_BASE_URL=http://127.0.0.1:$nomin npx playwright test measure.spec.ts --reporter=list > "$out/renders.log" 2>&1
echo ALL-DONE >> "$out/renders.log"
