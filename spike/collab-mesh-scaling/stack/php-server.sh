#!/usr/bin/env bash
# Spike only: the dev PHP server (packages/api/scripts/dev-php-server.sh) with
# five workers, like the reference PHP-FPM pool, and a request log.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "${HERE}/../../.." && pwd)"
APP_ROOT="${REPO}/apps/wegotworkspace"
export WGW_SPIKE_APP_ROOT="${APP_ROOT}"
export WGW_SPIKE_REQLOG="${WGW_SPIKE_REQLOG:-${HERE}/../results/requests.tsv}"
mkdir -p "$(dirname "${WGW_SPIKE_REQLOG}")"
(cd "${REPO}/packages/api" && php artisan wgw:schema-migrate)
exec env -u SABRE_BUILD_DIR PHP_CLI_SERVER_WORKERS="${PHP_WORKERS:-5}" WGW_DISABLE_LOGIN_THROTTLE=1 php \
  -d display_errors=0 -d post_max_size=32M -d upload_max_filesize=32M \
  -S 127.0.0.1:9080 -t "${APP_ROOT}" "${HERE}/router.php"
