#!/usr/bin/env bash
# Spike #2399 slice 2: the full fuzz, sharded. Usage: run-fuzz.sh <runs-per-shape> <out-dir> [parallel]
set -euo pipefail
RUNS=${1:-5000}; OUT=${2:-/tmp/vh-restore-fuzz}; PAR=${3:-5}; SHARD=500
cd "$(dirname "$0")/../../.."
mkdir -p "$OUT"
jobs=()
for shape in docs sheets text; do
  for ((from = 1; from <= RUNS; from += SHARD)); do jobs+=("$shape $from"); done
done
printf '%s\n' "${jobs[@]}" | xargs -P "$PAR" -L 1 bash -c \
  'FUZZ_SHAPES=$0 FUZZ_SEED=$1 FUZZ_RUNS='"$SHARD"' FUZZ_OUT='"$OUT"' npx vitest run --project unit src/spikes/version-history-restore/fuzz.test.ts > '"$OUT"'/log-$0-$1.txt 2>&1 && echo "done $0 $1"'
