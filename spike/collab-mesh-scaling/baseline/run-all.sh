#!/usr/bin/env bash
# Spike only: runs the baseline for each room size, one after the other.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="${1:-${HERE}/../results/baseline}"
mkdir -p "${OUT}"
for n in ${SIZES:-2 5 10 20}; do
  node "${HERE}/run-baseline.mjs" "${n}" "${OUT}" > "${OUT}/run-${n}.log" 2>&1 || echo "run ${n} failed" >> "${OUT}/run-${n}.log"
  sleep 100   # peers of the last run time out of the roster (90 s) before the next run
done
echo done > "${OUT}/DONE"
