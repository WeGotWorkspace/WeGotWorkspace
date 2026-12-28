#!/usr/bin/env bash
# Spike only: every relay measurement, one after the other.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
R="${1:-${HERE}/../../results}"
[ -n "${SKIP_5_10:-}" ] || SIZES=5,10 REPS=4 node "${HERE}/run-relay.mjs" "${R}/relay-5-10.json" > "${R}/relay-5-10.log" 2>&1
SIZES=20 REPS=2 node "${HERE}/run-relay.mjs" "${R}/relay-20.json" > "${R}/relay-20.log" 2>&1
SIZES=10 REPS=3 MODES=relay INTRO_LEAVES=1 node "${HERE}/run-relay.mjs" "${R}/relay-intro-leaves.json" > "${R}/relay-intro-leaves.log" 2>&1
SIZES=10 REPS=3 MODES=relay RELAY_DROP=0.2 node "${HERE}/run-relay.mjs" "${R}/relay-drop20.json" > "${R}/relay-drop20.log" 2>&1
echo done > "${R}/relay.DONE"
