#!/usr/bin/env bash
# Switch the test worktree to a PR (or main) so you can test it in the browser.
#
#   .claude/test-pr.sh 1658     # test PR #1658
#   .claude/test-pr.sh main     # back to main
#
# App: http://127.0.0.1:5190 · API: http://127.0.0.1:9090
# Accounts: admin / member, password storybook-dev (own database, separate from your dev data).
set -euo pipefail

WT="/Users/woutervroege/Sites/sabre-installer-test"
REPO="WeGotWorkspace/WeGotWorkspace"
target="${1:-}"
[[ -n "$target" ]] || { echo "usage: $0 <PR-number|main>" >&2; exit 1; }

cd "$WT"

# Generated types are rebuilt below, so local changes there are safe to drop.
git checkout -q -- packages/openapi-types/generated 2>/dev/null || true
if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "The test worktree has local changes; not switching:" >&2
  git status --short --untracked-files=no >&2
  exit 1
fi

before="$(git rev-parse HEAD)"

if [[ "$target" == "main" ]]; then
  git fetch -q origin main
  git checkout -q --detach origin/main
  label="main"
else
  git fetch -q origin "pull/${target}/head"
  git checkout -q --detach FETCH_HEAD
  label="PR #${target}: $(gh pr view "$target" -R "$REPO" --json title --jq .title 2>/dev/null || echo '?')"
fi
after="$(git rev-parse HEAD)"

restart=""
changed="$(git diff --name-only "$before" "$after")"
if grep -qx 'pnpm-lock.yaml' <<<"$changed"; then
  echo "JS dependencies changed: pnpm install…"
  pnpm install --frozen-lockfile >/dev/null
  restart="yes"
fi
if grep -qx 'packages/api/composer.lock' <<<"$changed"; then
  echo "PHP dependencies changed: composer install…"
  (cd packages/api && composer install --no-interaction --quiet)
fi

echo "Database migration…"
tools/with-root-env.sh -- php packages/api/artisan wgw:schema-migrate >/dev/null
echo "OpenAPI types…"
pnpm --filter @wgw/openapi-types run typegen >/dev/null

echo
echo "Now testing: ${label}"
echo "Commit:      ${after:0:9}"
echo "App:         http://127.0.0.1:5190   (admin / member, password storybook-dev)"
[[ -n "$restart" ]] && echo "Dependencies changed."
echo "Restart test-app (hot reload breaks on a branch switch), then reload the browser."
echo "The API picks up the new code by itself."
