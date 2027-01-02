#!/usr/bin/env bash
# Runs the gates of CI's api-quality, apps-quality and build jobs on this checkout, before a push,
# so a red CI round is found here instead. Usage: pnpm run ci:local [apps|api|bundle ...]
#
# - apps:   pnpm run ci:quality:apps with APPS_DONE_GATE_FULL=1 (unit + jsdom, as in CI).
# - api:    ci:quality:api's checks and the PHP done gate, its tests spread over the cores with
#           ParaTest (DONE_GATE_PROCESSES, default: the core count, at most 8).
#           Called directly, not through Composer: Composer stops a script after 900 seconds.
#           Without arguments this part runs only when the branch changes a file the API tests
#           read (tools/api-scope.mjs), as on a pull request; `pnpm run ci:local api` forces it.
#           IMAP/SMTP integration tests need CI's Dovecot container and skip here.
# - bundle: pnpm run build, then the bundle-size ratchet. Local builds measure route:calendar
#           about 20 KiB higher than CI; every other key matches, so treat that one with care.
#           Then `storybook build`, as the apps-e2e job runs it: only the merge queue builds
#           Storybook (it also goes through vite.config.ts), so a plugin that breaks it shows here.
#
# Every part runs to the end, so one round names every failure. Logs: $CI_LOCAL_LOGS
# (default: a new temporary folder). Exit code 1 when any part failed.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 2
# CI checks a commit: typegen:check fails on any uncommitted file in generated/, and it runs first
# in both gates, so a dirty tree would hide every other result. Commit first (a WIP commit is fine).
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "ci:local checks a commit, like CI: commit or set aside your changes first." >&2
  git status --short --untracked-files=no >&2
  exit 2
fi
LOGS="${CI_LOCAL_LOGS:-$(mktemp -d "${TMPDIR:-/tmp}/ci-local.XXXXXX")}"
mkdir -p "$LOGS"
PARTS=("$@")
if [ ${#PARTS[@]} -eq 0 ]; then
  PARTS=(apps bundle)
  if [ "$(node tools/api-scope.mjs --local)" = "api_tests=false" ]; then
    echo "api skipped: this branch changes no file the API tests read (tools/api-scope.mjs). Force it with: pnpm run ci:local api"
  else
    PARTS+=(api)
  fi
fi
wants() { [[ " ${PARTS[*]} " == *" $1 "* ]]; }

declare -a NAMES=() PIDS=()
# Stopping ci:local stops all of it: no part keeps running, and the build part is never reached.
stop_all() {
  trap - INT TERM
  [ ${#PIDS[@]} -gt 0 ] && pkill -TERM -P "$(printf '%s,' "${PIDS[@]}" | sed 's/,$//')" 2>/dev/null
  [ ${#PIDS[@]} -gt 0 ] && kill "${PIDS[@]}" 2>/dev/null
  echo "ci:local stopped" >&2
  exit 130
}
trap stop_all INT TERM
start() { # name, command...
  local name="$1"
  shift
  ("$@") >"$LOGS/$name.log" 2>&1 &
  NAMES+=("$name")
  PIDS+=("$!")
  echo "started $name → $LOGS/$name.log"
}

api_checks() {
  tools/with-root-env.sh run 'turbo run typegen:check --filter=@wgw/openapi-types' &&
    composer --working-dir packages/api lint &&
    composer --working-dir packages/api format:check &&
    pnpm run check:cli-names
}
api_gate() { (cd packages/api && php scripts/done-gate.php); }
apps_gate() { APPS_DONE_GATE_FULL=1 pnpm run ci:quality:apps; }
# The root build prunes Composer's dev packages (as for a release); put them back afterwards.
bundle() {
  local status=0
  { pnpm run build && pnpm run check:bundle-size; } || status=$?
  (cd packages/apps && pnpm exec storybook build --output-dir storybook-static) || status=1
  composer --working-dir packages/api install --no-interaction --no-progress --quiet || status=1
  return $status
}

if wants api; then
  start api-checks api_checks
  start api-gate api_gate
fi
wants apps && start apps-quality apps_gate
# The build shares turbo's cache and CPU with the apps gate; it runs after the others finish.

failed=()
for i in "${!PIDS[@]}"; do
  if wait "${PIDS[$i]}"; then echo "ok      ${NAMES[$i]}"; else
    echo "FAILED  ${NAMES[$i]} (tail of $LOGS/${NAMES[$i]}.log):"
    tail -25 "$LOGS/${NAMES[$i]}.log" | sed 's/^/    /'
    failed+=("${NAMES[$i]}")
  fi
done
if wants bundle; then
  if bundle >"$LOGS/bundle.log" 2>&1; then echo "ok      bundle"; else
    echo "FAILED  bundle (tail of $LOGS/bundle.log):"
    tail -12 "$LOGS/bundle.log" | sed 's/^/    /'
    failed+=(bundle)
  fi
fi

if [ ${#failed[@]} -gt 0 ]; then
  echo "ci:local failed: ${failed[*]}"
  exit 1
fi
echo "ci:local passed (${PARTS[*]})"
