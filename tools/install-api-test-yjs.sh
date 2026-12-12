#!/usr/bin/env bash
# CollabDocumentEndpointsTest encodes a large update by importing
# packages/apps/node_modules/yjs/dist/yjs.mjs. api-quality installs the JS
# workspace. The MySQL and coverage jobs do not, so place that one package
# on the path the test already imports.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
target="$root/packages/apps/node_modules/yjs/dist/yjs.mjs"
if [[ -f "$target" ]]; then
  exit 0
fi

# Install the exact version the lockfile holds, not the package.json range,
# so this install gets the same reviewed release as pnpm install does.
version=$(awk '/^  packages\/apps:/{f=1} f&&/^      yjs:/{g=1} g&&/version:/{print $2; exit}' "$root/pnpm-lock.yaml")
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "install-api-test-yjs: no exact yjs version in pnpm-lock.yaml (got '$version')" >&2
  exit 1
fi
dest="${RUNNER_TEMP:-$(mktemp -d)}/wgw-api-test-yjs"
rm -rf "$dest"
mkdir -p "$dest"
# yjs's own dependency (lib0) is a range: --before applies the same 3-day
# release age as minimumReleaseAge in pnpm-workspace.yaml.
before=$(node -p 'new Date(Date.now() - 3 * 864e5).toISOString()')
npm install --ignore-scripts --before="$before" --prefix "$dest" "yjs@${version}"
mkdir -p "$root/packages/apps/node_modules"
ln -sfn "$dest/node_modules/yjs" "$root/packages/apps/node_modules/yjs"
test -f "$target"
