#!/usr/bin/env bash
# Admin → Updates end to end on a shared-hosting stand-in: Apache + PHP with
# .htaccess active, the release ZIP as document root, a browser in front.
#
#   MODE=self     (default) the candidate's own updater: install the candidate
#                 as the previous patch version with a marked sw.js, then update
#                 to the candidate. Gates the updater code this revision ships,
#                 which is what runs the next update on every install.
#   MODE=release  the published release before the candidate, updated by its
#                 own (older) updater. Gates data, migrations and sign-ins, and
#                 that the candidate's first request puts its app shell at the
#                 root even when the old updater left the old one there.
#
# Input: an unsigned candidate ZIP (node tools/build-wegotworkspace-release.mjs),
# found in dist/releases or named by WGW_ZIP_UPDATE_CANDIDATE. Everything else
# (CA, TLS cert, release signing key, signed manifest) is generated here and
# thrown away. The installed tree gets the throwaway public key in place of
# the release key; nothing else in it is changed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="${MODE:-self}"
PORT="${WGW_ZIP_UPDATE_PORT:-18093}"
HOST="${WGW_ZIP_UPDATE_HOST:-wgw-zip-update.localhost}"
CANDIDATE="${WGW_ZIP_UPDATE_CANDIDATE:-}"
PREVIOUS="${WGW_ZIP_UPDATE_PREVIOUS:-}"
REPO="${WGW_ZIP_UPDATE_REPO:-WeGotWorkspace/WeGotWorkspace}"
KEEP="${WGW_ZIP_UPDATE_KEEP:-0}"
IMAGE="wgw-zip-update-e2e:local"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/wgw-zip-update.XXXXXX")"
CID=""

case "$MODE" in
  self | release) ;;
  *) echo "MODE must be self or release" >&2; exit 2 ;;
esac

cleanup() {
  local status=$?
  if [[ -n "$CID" ]]; then
    if [[ "$status" -ne 0 ]]; then
      echo "---- container log ----" >&2
      docker logs "$CID" 2>&1 | tail -60 >&2 || true
      echo "---- update log ----" >&2
      docker exec "$CID" sh -c 'cat /var/www/*/updates/update.log 2>/dev/null | tail -40' >&2 || true
    fi
    [[ "$KEEP" == "1" ]] || docker rm -f "$CID" >/dev/null 2>&1 || true
  fi
  if [[ "$KEEP" == "1" ]]; then
    echo "Kept ${WORK} and container ${CID}" >&2
  else
    rm -rf "$WORK"
  fi
  return "$status"
}
trap cleanup EXIT

bump_patch() {
  local major minor patch
  IFS=. read -r major minor patch <<<"${1%%-*}"
  echo "${major}.${minor}.$((patch + 1))"
}

# Prints the higher of two x.y.z versions.
max_version() {
  printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1
}

if [[ -z "$CANDIDATE" ]]; then
  CANDIDATE="$(find "$ROOT/dist/releases" -maxdepth 1 -name 'wegotworkspace-deploy-*.zip' -print 2>/dev/null | head -1 || true)"
fi
if [[ ! -f "$CANDIDATE" ]]; then
  echo "No candidate ZIP: run node tools/build-wegotworkspace-release.mjs or set WGW_ZIP_UPDATE_CANDIDATE" >&2
  exit 2
fi

mkdir -p "$WORK/candidate" "$WORK/installed" "$WORK/feed" "$WORK/tls"
unzip -q "$CANDIDATE" -d "$WORK/candidate"
CANDIDATE_VERSION="$(tr -d '[:space:]' <"$WORK/candidate/VERSION")"

if [[ "$MODE" == "release" ]]; then
  if [[ -z "$PREVIOUS" ]]; then
    tag="$(gh release view -R "$REPO" --json tagName -q .tagName)"
    PREVIOUS="$WORK/previous.zip"
    gh release download "$tag" -R "$REPO" -p 'wegotworkspace-deploy-*.zip' -O "$PREVIOUS"
  fi
  unzip -q "$PREVIOUS" -d "$WORK/installed"
  INSTALLED_VERSION="$(tr -d '[:space:]' <"$WORK/installed/VERSION")"
  TARGET_VERSION="$(bump_patch "$(max_version "$INSTALLED_VERSION" "$CANDIDATE_VERSION")")"
  CHECK_SW=1
else
  # Same build on both sides; only VERSION and the sw.js marker differ.
  cp -R "$WORK/candidate/." "$WORK/installed/"
  TARGET_VERSION="$(bump_patch "$CANDIDATE_VERSION")"
  INSTALLED_VERSION="$CANDIDATE_VERSION"
  printf '%s\n' "$INSTALLED_VERSION" >"$WORK/installed/VERSION"
  CHECK_SW=1
fi
printf '%s\n' "$TARGET_VERSION" >"$WORK/candidate/VERSION"
echo "Mode ${MODE}: ${INSTALLED_VERSION} -> ${TARGET_VERSION} (service worker checks: ${CHECK_SW})"

# The previous build's worker is recognisable from inside the worker. The
# shell dist copy gets the marker too: the root shell is synced from it.
for sw in "$WORK/installed/sw.js" "$WORK/installed/packages/apps/shell/dist/sw.js"; do
  [[ -f "$sw" ]] && printf '\nself.__WGW_E2E_PREVIOUS_BUILD = true;\n' >>"$sw"
done

# Throwaway CA, TLS cert for updates.test, and release signing key.
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=zip-update-e2e CA" \
  -keyout "$WORK/tls/ca-key.pem" -out "$WORK/tls/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=updates.test" \
  -keyout "$WORK/tls/updates.test-key.pem" -out "$WORK/tls/updates.csr" 2>/dev/null
printf 'subjectAltName=DNS:updates.test\n' >"$WORK/tls/san.ext"
openssl x509 -req -in "$WORK/tls/updates.csr" -CA "$WORK/tls/ca.pem" -CAkey "$WORK/tls/ca-key.pem" \
  -CAcreateserial -days 2 -extfile "$WORK/tls/san.ext" -out "$WORK/tls/updates.test.pem" 2>/dev/null
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$WORK/release-key.pem" 2>/dev/null
openssl pkey -in "$WORK/release-key.pem" -pubout -out "$WORK/installed/packages/api/resources/update/update-public-key.pem"

# Signed candidate and manifest, as the release workflow publishes them.
PACKAGE="wegotworkspace-deploy-${TARGET_VERSION}.zip"
(cd "$WORK/candidate" && zip -qr -X "$WORK/feed/$PACKAGE" .)
CHECKSUM="$(openssl dgst -sha256 -r "$WORK/feed/$PACKAGE" | cut -d' ' -f1)"
SIGNATURE="$(printf '%s' "$CHECKSUM" | openssl dgst -sha256 -sign "$WORK/release-key.pem" | openssl base64 -A)"
cat >"$WORK/feed/manifest.json" <<JSON
{
  "name": "wegotworkspace",
  "version": "${TARGET_VERSION}",
  "package_name": "${PACKAGE}",
  "package_url": "https://updates.test/${PACKAGE}",
  "checksum_sha256": "${CHECKSUM}",
  "checksum_signature": "${SIGNATURE}",
  "min_php": "8.3.0",
  "min_schema": 1,
  "released_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "notes_url": "https://updates.test/notes"
}
JSON
chmod -R a+rX "$WORK/feed" "$WORK/tls"

# Self mode runs on a SQLite-only host (no pdo_mysql), like many small
# shared hosts; older releases in release mode asked for pdo_mysql up front.
WITH_PDO_MYSQL=1
[[ "$MODE" == "self" ]] && WITH_PDO_MYSQL=0
IMAGE="${IMAGE}-mysql${WITH_PDO_MYSQL}"
docker build -q --build-arg "WITH_PDO_MYSQL=${WITH_PDO_MYSQL}" -t "$IMAGE" "$ROOT/tools/zip-update-e2e" >/dev/null
docker run --rm --entrypoint php "$IMAGE" -m | grep -qx pdo_mysql && echo "Host PHP has pdo_mysql" || echo "Host PHP has no pdo_mysql"
CID="$(docker create -p "127.0.0.1:${PORT}:80" --add-host updates.test:127.0.0.1 \
  -v "$WORK/feed:/srv/feed:ro" -v "$WORK/tls:/srv/tls:ro" "$IMAGE")"
# Copied, not mounted: file ownership and permissions as on a real host.
docker cp "$WORK/installed/." "$CID:/var/www/html/"
docker start "$CID" >/dev/null

BASE="http://${HOST}:${PORT}"
for _ in $(seq 1 60); do
  curl -fsS --resolve "${HOST}:${PORT}:127.0.0.1" "${BASE}/api/v1/health" >/dev/null 2>&1 && break
  sleep 2
done
curl -fsS --resolve "${HOST}:${PORT}:127.0.0.1" "${BASE}/api/v1/health" >/dev/null

export WGW_API_E2E_NO_SERVER=1
export WGW_INSTALL_BASE_URL="$BASE"
export WGW_API_BASE_URL="$BASE"
export WGW_E2E_DB=sqlite
export WGW_E2E_ADMIN_USER="${WGW_E2E_ADMIN_USER:-admin}"
export WGW_E2E_ADMIN_PASS="${WGW_E2E_ADMIN_PASS:-longpassword99}"
export WGW_E2E_ADMIN_EMAIL="${WGW_E2E_ADMIN_EMAIL:-admin@e2e.test}"
cd "$ROOT/tools/api-e2e"
if [[ "$MODE" == "release" ]]; then
  export WGW_E2E_INSTALL_RELEASE=1
fi
pnpm exec playwright test e2e/install.fresh.spec.ts --retries=0
unset WGW_E2E_INSTALL_RELEASE

# Point the installed site at the test feed. The installer put .env outside
# the document root; packages/api/.env.path names it.
docker exec -u www-data "$CID" sh -euc '
  env_file="$(grep -v "^[[:space:]]*#" /var/www/html/packages/api/.env.path | grep -v "^[[:space:]]*$" | head -1)"
  printf "\nWGW_UPDATE_FEED_URL=https://updates.test/manifest.json\n" >>"$env_file"
'
# PHP can reach the feed over the throwaway CA.
docker exec "$CID" php -r 'exit(file_get_contents("https://updates.test/manifest.json") === false ? 1 : 0);'

# An install with calendars, contacts, notes, tasks and files: the old
# updater runs the new migrations' backfills over that data (#3189).
if [[ "$MODE" == "release" ]]; then
  WGW_UPGRADE_BASE_URL="$BASE" WGW_UPGRADE_MANIFEST="$WORK/integrity.json" \
    node "$ROOT/tools/upgrade-e2e/integrity.mjs" seed
fi

export WGW_ZIP_UPDATE_E2E=1
export WGW_ZIP_UPDATE_TARGET="$TARGET_VERSION"
export WGW_ZIP_UPDATE_CANDIDATE_ROOT="$WORK/candidate"
export WGW_ZIP_UPDATE_CHECK_SW="$CHECK_SW"
pnpm exec playwright test e2e/zip-update.spec.ts --retries=0
if [[ "$MODE" == "release" ]]; then
  WGW_UPGRADE_BASE_URL="$BASE" WGW_UPGRADE_MANIFEST="$WORK/integrity.json" \
    node "$ROOT/tools/upgrade-e2e/integrity.mjs" verify
fi

# Files on disk match the candidate; a custom root .htaccess survives.
docker exec "$CID" sh -euc "test \"\$(cat /var/www/html/VERSION)\" = '${TARGET_VERSION}'"
if [[ "$CHECK_SW" == "1" ]]; then
  for file in sw.js index.html packages/.htaccess; do
    want="$(openssl dgst -sha256 -r "$WORK/candidate/$file" | cut -d' ' -f1)"
    have="$(docker exec "$CID" sha256sum "/var/www/html/$file" | cut -d' ' -f1)"
    if [[ "$want" != "$have" ]]; then
      echo "${file} after the update differs from the candidate" >&2
      exit 1
    fi
  done
fi
echo "ZIP update e2e (${MODE}) passed: ${INSTALLED_VERSION} -> ${TARGET_VERSION}"
