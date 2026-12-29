#!/usr/bin/env bash
# Spike only: runs the jsdom library benchmark once from inside packages/apps, then removes the copy.
#   [test file name, default book-scale-bench.test.tsx]
#   SPIKE_BENCH_SIZES=25,50,100,250,500,1000 SPIKE_BENCH_OUT=/path/out.json spike/docs-book-scale/bench/run-bench.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "${HERE}/../../.." && pwd)"
DEST="${REPO}/packages/apps/src/zz-book-scale-bench.test.tsx"
TEST="${1:-book-scale-bench.test.tsx}"
cp "${HERE}/${TEST}" "${DEST}"
trap 'rm -f "${DEST}"' EXIT
cd "${REPO}/packages/apps"
NODE_OPTIONS="--max-old-space-size=8192" npx vitest run --project jsdom src/zz-book-scale-bench.test.tsx --reporter=dot
