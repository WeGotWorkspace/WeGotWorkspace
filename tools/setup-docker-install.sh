#!/bin/sh
# WeGotWorkspace Docker install lifecycle — install, start, stop, upgrade, backup.
# Published as both `install` (curl|sh default) and `setup.sh` on GitHub Releases.
set -eu

WGW_GITHUB_REPO="${WGW_GITHUB_REPO:-WeGotWorkspace/wegotworkspace}"
WGW_RELEASE_BASE="https://github.com/${WGW_GITHUB_REPO}/releases"
# Empty: follow the update channel (see manifest_url).
WGW_MANIFEST_URL="${WGW_MANIFEST_URL:-}"
WGW_CHANNEL_FLAG=""
WGW_INSTALL_DIR="${WGW_INSTALL_DIR:-./wegotworkspace}"
WGW_VERSION="${WGW_VERSION:-latest}"
WGW_HTTP_PORT="${WGW_HTTP_PORT:-}"
WGW_SQLITE=0
WGW_FORCE=0
WGW_UPGRADE=0
WGW_UPGRADE_VERSION=""
WGW_YES=0
WGW_DRY_RUN=0
WGW_LOCAL=0
WGW_PLATFORM_ENSURED=0

COMPOSE_FILE="docker-compose.yml"
ENV_FILE=".env"
# Executed: $0 is this file. Sourced by bash: $0 is the caller (the test
# shell, or the release-smoke runner), and BASH_SOURCE is this file.
if [ -n "${BASH_SOURCE:-}" ] && [ "${BASH_SOURCE}" != "$0" ]; then
  SETUP_SCRIPT_DIR=$(CDPATH= cd "$(dirname "${BASH_SOURCE}")" && pwd)
else
  SETUP_SCRIPT_DIR=$(CDPATH= cd "$(dirname "$0")" && pwd)
fi

usage() {
  cat <<'EOF'
WeGotWorkspace Docker install helper.

Usage:
  curl -fsSL .../install | sh                          Install and start (default)
  curl -fsSL .../install | sh -s -- [options] [cmd]
  bash setup.sh [options] [command]

Commands (default: install):
  install          Create wegotworkspace/, download assets, pull, up -d, wait for health
  start            docker compose up -d (after stop)
  stop             docker compose down
  restart          Recreate containers so .env changes apply (up -d --force-recreate)
  status           Show install dir, image tag, health, compose profile
  check            Compare installed tag to the channel's latest release
  upgrade [ver]    Backup, update image tag, pull, up -d, health check
  backup           Archive volumes (+ MySQL dump when mysql profile)
  logs             docker compose logs -f
  help             Show this message

Options:
  --sqlite         SQLite-only stack (no MariaDB)
  --version VER    Pin release / image tag (default: latest)
  --channel NAME   Update channel: stable (default), beta, or edge. Saved
                   to .env as WGW_UPDATE_CHANNEL. Edge is built from main
                   and is not for production data.
  --upgrade [VER]  Upgrade existing install (same as: upgrade [VER]; omit VER for latest)
  --yes            Skip upgrade confirmation prompt
  --dry-run        Show upgrade target without pulling or recreating
  --local          Use docker/install assets from this repo (contributor pre-release testing)
  --force          Overwrite existing wegotworkspace/ on install
  -h, --help       Show this message

Environment:
  WGW_INSTALL_DIR  Install directory (default: ./wegotworkspace)
  WGW_HTTP_PORT    Host HTTP port (default: 8080)
  WGW_VERSION      Release tag when not passed via --version

Examples:
  curl -fsSL .../install | sh
  WGW_HTTP_PORT=9090 curl -fsSL .../install | sh
  curl -fsSL .../install | sh -s -- --sqlite
  bash tools/setup-docker-install.sh --local --version 0.0.0-dev
  curl -fsSL .../install | sh -s -- --version 1.2.0
  curl -fsSL .../install | sh -s -- --upgrade 1.2.0
  curl -fsSL .../install | sh -s -- --upgrade --yes
  curl -fsSL .../install | sh -s -- --channel beta
  cd wegotworkspace && bash setup.sh check
  cd wegotworkspace && bash setup.sh upgrade
  cd wegotworkspace && bash setup.sh upgrade 1.2.0
  cd wegotworkspace && bash setup.sh upgrade --channel beta
EOF
}

log() {
  printf '[wegotworkspace] %s\n' "$*"
}

die() {
  printf '[wegotworkspace] Error: %s\n' "$*" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Required command not found: $1"
}

check_docker() {
  need_cmd docker
  if ! docker info >/dev/null 2>&1; then
    die "Docker is not running. Start Docker Engine and try again."
  fi
  if ! docker compose version >/dev/null 2>&1; then
    die "Docker Compose v2 is required (docker compose). Install Docker Desktop or the compose plugin."
  fi
}

docker_host_arch() {
  case "$(uname -m)" in
    arm64 | aarch64) printf '%s' arm64 ;;
    x86_64 | amd64) printf '%s' amd64 ;;
    *) printf '%s' "$(uname -m)" ;;
  esac
}

image_ref() {
  load_env
  if [ -n "${WGW_IMAGE:-}" ]; then
    printf '%s' "$WGW_IMAGE"
    return
  fi
  printf 'ghcr.io/wegotworkspace/wegotworkspace:%s' "$WGW_VERSION"
}

image_supports_host_arch() {
  image=$1
  arch=$(docker_host_arch)
  manifest=$(docker manifest inspect "$image" 2>/dev/null) || return 1
  printf '%s' "$manifest" | grep -q "\"architecture\": \"${arch}\""
}

ensure_docker_platform() {
  if [ "$WGW_PLATFORM_ENSURED" -eq 1 ]; then
    return 0
  fi
  WGW_PLATFORM_ENSURED=1

  arch=$(docker_host_arch)
  case "$arch" in
    arm64) ;;
    *) return 0 ;;
  esac

  image=$(image_ref)
  if image_supports_host_arch "$image"; then
    return 0
  fi

  export DOCKER_DEFAULT_PLATFORM=linux/amd64
  log "Apple Silicon: ${image} has no linux/arm64 build yet; using amd64 emulation (DOCKER_DEFAULT_PLATFORM=linux/amd64)."
  log "Enable Rosetta for x86_64/amd64 emulation in Docker Desktop if pulls fail."
}

pull_images() {
  ensure_docker_platform
  log "Pulling images..."
  if compose pull; then
    return 0
  fi
  die "Image pull failed. Run: cd ${WGW_INSTALL_DIR} && sh setup.sh logs"
}

resolve_install_dir() {
  parent=$(dirname "$WGW_INSTALL_DIR")
  base=$(basename "$WGW_INSTALL_DIR")
  if parent=$(cd "$parent" 2>/dev/null && pwd); then
    WGW_INSTALL_DIR="${parent}/${base}"
  fi
}

install_dir_from_cwd() {
  if [ -f "./${COMPOSE_FILE}" ] && [ -f "./${ENV_FILE}" ]; then
    WGW_INSTALL_DIR=$(pwd)
  fi
}

download_url() {
  asset=$1
  if [ "$WGW_VERSION" = "latest" ]; then
    printf '%s/latest/download/%s' "$WGW_RELEASE_BASE" "$asset"
  elif is_edge_version "$WGW_VERSION"; then
    # Edge builds have no release of their own; the rolling channel-edge
    # release holds the newest one.
    printf '%s/download/channel-edge/%s' "$WGW_RELEASE_BASE" "$asset"
  else
    printf '%s/download/v%s/%s' "$WGW_RELEASE_BASE" "$WGW_VERSION" "$asset"
  fi
}

fetch_asset() {
  asset=$1
  dest=$2
  if [ "$WGW_LOCAL" -eq 1 ]; then
    local_src="${SETUP_SCRIPT_DIR}/../docker/install/${asset}"
    if [ ! -f "$local_src" ]; then
      die "Local asset not found: ${local_src} (run from repo checkout with --local)"
    fi
    cp "$local_src" "$dest"
    log "Copied ${asset} from ${local_src}"
    return 0
  fi
  url=$(download_url "$asset")
  log "Downloading ${asset} from ${url}"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$dest"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    die "curl or wget is required to download release assets."
  fi
}

fetch_env_example() {
  dest=$1
  if [ "$WGW_LOCAL" -eq 1 ]; then
    local_src="${SETUP_SCRIPT_DIR}/../docker/install/.env.example"
    if [ ! -f "$local_src" ]; then
      die "Local env example not found: ${local_src}"
    fi
    cp "$local_src" "$dest"
    log "Copied .env.example from ${local_src}"
    return 0
  fi
  for asset in env.example default.env.example .env.example; do
    url=$(download_url "$asset")
    log "Trying ${asset} from ${url}"
    if command -v curl >/dev/null 2>&1; then
      if curl -fsSL "$url" -o "$dest"; then
        log "Downloaded ${asset}"
        return 0
      fi
    elif command -v wget >/dev/null 2>&1; then
      if wget -qO "$dest" "$url" 2>/dev/null; then
        log "Downloaded ${asset}"
        return 0
      fi
    else
      die "curl or wget is required to download release assets."
    fi
  done
  die "Could not download env example (tried env.example, default.env.example, .env.example)."
}

normalize_semver() {
  printf '%s' "$1" | sed 's/^v//'
}

is_edge_version() {
  case "$1" in
    *-edge.*) return 0 ;;
    *) return 1 ;;
  esac
}

validate_channel() {
  case "$1" in
    stable | beta | edge) return 0 ;;
    *) die "Unknown update channel: $1 (expected stable, beta, or edge)" ;;
  esac
}

# Channel from --channel, else WGW_UPDATE_CHANNEL in .env, else stable.
# Sources .env: call it in a subshell, $(update_channel).
update_channel() {
  load_env
  channel="${WGW_CHANNEL_FLAG:-${WGW_UPDATE_CHANNEL:-stable}}"
  validate_channel "$channel"
  printf '%s' "$channel"
}

# Stable is GitHub's latest release (prereleases excluded). Beta and edge are
# rolling prereleases whose manifest.json is replaced on every publish.
manifest_url() {
  if [ -n "$WGW_MANIFEST_URL" ]; then
    printf '%s' "$WGW_MANIFEST_URL"
    return
  fi
  channel=$(update_channel)
  if [ "$channel" = "stable" ]; then
    printf '%s/latest/download/manifest.json' "$WGW_RELEASE_BASE"
  else
    printf '%s/download/channel-%s/manifest.json' "$WGW_RELEASE_BASE" "$channel"
  fi
}

# Write WGW_UPDATE_CHANNEL to .env when --channel was passed.
save_update_channel() {
  env_path=$1
  [ -n "$WGW_CHANNEL_FLAG" ] || return 0
  channel=$(update_channel)
  if grep -q '^WGW_UPDATE_CHANNEL=' "$env_path"; then
    sed_inplace "s|^WGW_UPDATE_CHANNEL=.*|WGW_UPDATE_CHANNEL=${channel}|" "$env_path"
  else
    printf '\nWGW_UPDATE_CHANNEL=%s\n' "$channel" >>"$env_path"
  fi
  log "Update channel: ${channel}"
}

fetch_manifest() {
  url=$(manifest_url)
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- "$url"
  else
    die "curl or wget is required to fetch release manifest."
  fi
}

parse_manifest_version() {
  manifest=$1
  version=$(printf '%s' "$manifest" | grep '"version"' | head -1 | sed 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/')
  if [ -z "$version" ]; then
    die "Could not parse version from manifest.json"
  fi
  normalize_semver "$version"
}

resolve_latest_version() {
  manifest=$(fetch_manifest)
  parse_manifest_version "$manifest"
}

image_tag_from_env() {
  load_env
  if [ -n "${WGW_IMAGE:-}" ]; then
    printf '%s' "$WGW_IMAGE" | sed 's/.*://'
    return
  fi
  printf '%s' "${WGW_VERSION:-latest}"
}

# Compare two semver strings, prereleases included (1.0.0-beta.2 <
# 1.0.0-beta.10 < 1.0.0). Return 0 if equal, 1 if $1 > $2, 2 if $1 < $2.
semver_cmp() {
  a=$(normalize_semver "$1")
  b=$(normalize_semver "$2")
  a_core=${a%%-*}
  b_core=${b%%-*}
  a_pre=""
  b_pre=""
  case "$a" in *-*) a_pre=${a#*-} ;; esac
  case "$b" in *-*) b_pre=${b#*-} ;; esac

  i=1
  while [ "$i" -le 3 ]; do
    x=$(printf '%s' "$a_core" | cut -d. -f"$i")
    y=$(printf '%s' "$b_core" | cut -d. -f"$i")
    if [ "${x:-0}" -gt "${y:-0}" ]; then return 1; fi
    if [ "${x:-0}" -lt "${y:-0}" ]; then return 2; fi
    i=$((i + 1))
  done

  # A release outranks its own prereleases.
  if [ -z "$a_pre" ] && [ -z "$b_pre" ]; then return 0; fi
  if [ -z "$a_pre" ]; then return 1; fi
  if [ -z "$b_pre" ]; then return 2; fi

  while [ -n "$a_pre" ] || [ -n "$b_pre" ]; do
    if [ -z "$a_pre" ]; then return 2; fi
    if [ -z "$b_pre" ]; then return 1; fi
    x=${a_pre%%.*}
    y=${b_pre%%.*}
    case "$a_pre" in *.*) a_pre=${a_pre#*.} ;; *) a_pre="" ;; esac
    case "$b_pre" in *.*) b_pre=${b_pre#*.} ;; *) b_pre="" ;; esac
    if [ "$x" = "$y" ]; then continue; fi
    case "$x$y" in
      *[!0-9]*)
        # Numeric identifiers sort before alphanumeric ones.
        case "$x" in *[!0-9]* | "") x_num=0 ;; *) x_num=1 ;; esac
        case "$y" in *[!0-9]* | "") y_num=0 ;; *) y_num=1 ;; esac
        if [ "$x_num" -eq 1 ]; then return 2; fi
        if [ "$y_num" -eq 1 ]; then return 1; fi
        if [ "$(printf '%s\n%s\n' "$x" "$y" | LC_ALL=C sort | head -1)" = "$x" ]; then return 2; fi
        return 1
        ;;
      *)
        if [ "$x" -gt "$y" ]; then return 1; fi
        return 2
        ;;
    esac
  done
  return 0
}

# An edge build and a beta or rc of the same X.Y.Z do not tell which is
# newer: edge builds of X.Y.Z run before and after those tags. So an edge
# install skips them and waits for a newer edge build or the X.Y.Z release.
# Same rule as ReleaseVersion::isUpgrade in the API.
edge_skips() {
  skip_target=$(normalize_semver "$1")
  skip_installed=$(normalize_semver "$2")
  case "$skip_installed" in *-edge.*) ;; *) return 1 ;; esac
  case "$skip_target" in
    *-edge.*) return 1 ;;
    *-*) [ "${skip_target%%-*}" = "${skip_installed%%-*}" ] ;;
    *) return 1 ;;
  esac
}

confirm_upgrade() {
  target=$1
  if [ "$WGW_YES" -eq 1 ]; then
    return 0
  fi
  if [ ! -t 0 ]; then
    die "Refusing upgrade without confirmation on non-interactive stdin. Pass --yes to confirm upgrade to ${target}."
  fi
  printf '[wegotworkspace] Upgrade to %s? [y/N] ' "$target"
  read -r answer
  case "$answer" in
    y | Y | yes | YES) return 0 ;;
    *) return 1 ;;
  esac
}

sed_inplace() {
  expr=$1
  file=$2
  tmp="${file}.wgw-setup.tmp"
  sed "$expr" "$file" >"$tmp" && mv "$tmp" "$file"
}

write_env_from_example() {
  path=$1
  example=$2
  cp "$example" "$path"
  if grep -q '^# WGW_IMAGE=' "$path"; then
    sed_inplace "s|^# WGW_IMAGE=.*|WGW_IMAGE=ghcr.io/wegotworkspace/wegotworkspace:${WGW_VERSION}|" "$path"
  elif ! grep -q '^WGW_IMAGE=' "$path"; then
    printf '\nWGW_IMAGE=ghcr.io/wegotworkspace/wegotworkspace:%s\n' "$WGW_VERSION" >>"$path"
  fi
  # MariaDB only takes the password when it creates its volume, so a kept volume keeps the old one.
  if ! docker volume inspect "${COMPOSE_PROJECT_NAME:-wegotworkspace}_wgw-db" >/dev/null 2>&1; then
    db_password=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
    root_password=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
    sed_inplace "s/^WGW_DB_PASSWORD=wgw\$/WGW_DB_PASSWORD=${db_password}/; s/^MARIADB_PASSWORD=wgw\$/MARIADB_PASSWORD=${db_password}/; s/^MARIADB_ROOT_PASSWORD=wgw-root\$/MARIADB_ROOT_PASSWORD=${root_password}/" "$path"
  elif [ -n "${kept_db_passwords:-}" ]; then
    printf '%s\n' "$kept_db_passwords" | awk -F= 'NR == FNR { kept[$1] = $0; next } $1 in kept { $0 = kept[$1] } 1' - "$path" >"${path}.wgw-setup.tmp" && mv "${path}.wgw-setup.tmp" "$path"
  fi
}

apply_sqlite_profile() {
  env_path=$1
  if [ "$WGW_SQLITE" -eq 1 ]; then
    sed_inplace 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=sqlite/' "$env_path"
    sed_inplace 's/^WGW_WAIT_FOR_DB=.*/WGW_WAIT_FOR_DB=0/' "$env_path"
    sed_inplace 's/^WGW_DB_HOST=.*/WGW_DB_HOST=/' "$env_path"
    # .env.example always sets WGW_DB_DATABASE, so the compose fallback never
    # runs. Containers mount the content volume at /var/wgw/content. MySQL
    # keeps the database name wgw.
    sed_inplace 's|^WGW_DB_DATABASE=.*|WGW_DB_DATABASE=/var/wgw/content/db.sqlite|' "$env_path"
  fi
}

apply_http_port() {
  env_path=$1
  if [ -n "$WGW_HTTP_PORT" ]; then
    if grep -q '^WGW_HTTP_PORT=' "$env_path"; then
      sed_inplace "s/^WGW_HTTP_PORT=.*/WGW_HTTP_PORT=${WGW_HTTP_PORT}/" "$env_path"
    else
      printf '\nWGW_HTTP_PORT=%s\n' "$WGW_HTTP_PORT" >>"$env_path"
    fi
  fi
}

prompt_http_port() {
  if [ -n "$WGW_HTTP_PORT" ]; then
    return 0
  fi
  if [ ! -t 0 ]; then
    return 0
  fi
  default_port="8080"
  printf 'HTTP port [%s]: ' "$default_port"
  read -r answer
  if [ -n "$answer" ]; then
    WGW_HTTP_PORT="$answer"
  fi
}

compose() {
  ensure_docker_platform
  docker compose -f "${WGW_INSTALL_DIR}/${COMPOSE_FILE}" --env-file "${WGW_INSTALL_DIR}/${ENV_FILE}" "$@"
}

load_env() {
  if [ -f "${WGW_INSTALL_DIR}/${ENV_FILE}" ]; then
    # shellcheck disable=SC1090
    . "${WGW_INSTALL_DIR}/${ENV_FILE}"
  fi
}

read_http_port() {
  load_env
  printf '%s' "${WGW_HTTP_PORT:-8080}"
}

# The address the web port is published on (WGW_HTTP_BIND), as a URL host.
# Unset or a wildcard bind is reached on loopback; any other address is the
# only one Docker listens on, so the health check must use it (#2754).
read_http_host() {
  load_env
  bind="${WGW_HTTP_BIND:-}"
  case "$bind" in
    "" | 0.0.0.0 | "::" | "[::]") printf '127.0.0.1' ;;
    \[*) printf '%s' "$bind" ;;
    *:*) printf '[%s]' "$bind" ;;
    *) printf '%s' "$bind" ;;
  esac
}

http_base_url() {
  printf 'http://%s:%s' "$(read_http_host)" "$(read_http_port)"
}

# Keep the lifecycle script next to the stack, as the docs and --help say
# (`cd wegotworkspace && bash setup.sh ...`). Install writes it, upgrade
# refreshes it to the target release's copy (#2753). Written to a temp file and
# moved into place, so a running `bash setup.sh upgrade` keeps reading its own
# (unlinked) copy. A release without the asset only warns: the stack matters more.
save_setup_script() {
  [ "$WGW_LOCAL" -eq 1 ] && return 0
  dest="${WGW_INSTALL_DIR}/setup.sh"
  tmp="${dest}.download.$$"
  if (fetch_asset "setup.sh" "$tmp") && [ -s "$tmp" ] && head -n 1 "$tmp" | grep -q '^#!'; then
    chmod 755 "$tmp"
    mv -f "$tmp" "$dest"
    log "Saved ${dest}"
  else
    rm -f "$tmp"
    log "Warning: could not download setup.sh; get it from ${WGW_RELEASE_BASE} if you need it."
  fi
}

wait_for_health() {
  url="$(http_base_url)/api/v1/health"
  log "Waiting for health at ${url} ..."
  i=0
  while [ "$i" -lt 60 ]; do
    if curl -fsS "$url" 2>/dev/null | grep -q '"status":"ok"'; then
      return 0
    fi
    i=$((i + 1))
    sleep 2
  done
  die "Health check timed out after 120s. Run: cd ${WGW_INSTALL_DIR} && sh setup.sh logs"
}

print_success() {
  host=$(read_http_host)
  [ "$host" = "127.0.0.1" ] && host=localhost
  port=$(read_http_port)
  load_env
  profiles="${COMPOSE_PROFILES:-mysql}"
  printf '\nWeGotWorkspace is running.\n'
  printf 'Open http://%s:%s/install/ to finish setup.\n' "$host" "$port"
  if [ "$profiles" = "mysql" ]; then
    printf 'MySQL wizard defaults: host db, database and user wgw, password MARIADB_PASSWORD in %s/%s\n' "$WGW_INSTALL_DIR" "$ENV_FILE"
  else
    printf 'SQLite mode: choose SQLite in the installer wizard.\n'
  fi
}

cmd_install() {
  check_docker
  if [ "$WGW_LOCAL" -eq 1 ]; then
    WGW_INSTALL_DIR="${SETUP_SCRIPT_DIR}/../docker/install"
    resolve_install_dir
    log "Local install mode: ${WGW_INSTALL_DIR}"
    if [ ! -f "${WGW_INSTALL_DIR}/${ENV_FILE}" ]; then
      cp "${WGW_INSTALL_DIR}/.env.example" "${WGW_INSTALL_DIR}/${ENV_FILE}"
    fi
    apply_sqlite_profile "${WGW_INSTALL_DIR}/${ENV_FILE}"
    prompt_http_port
    apply_http_port "${WGW_INSTALL_DIR}/${ENV_FILE}"
    log "Building and starting stack..."
    compose up -d --build
    wait_for_health
    print_success
    return 0
  fi

  resolve_install_dir

  if [ -d "$WGW_INSTALL_DIR" ] && [ -n "$(ls -A "$WGW_INSTALL_DIR" 2>/dev/null || true)" ]; then
    if [ "$WGW_FORCE" -ne 1 ]; then
      die "Install directory already exists: ${WGW_INSTALL_DIR}. Use --force to overwrite or run upgrade."
    fi
    log "Removing existing ${WGW_INSTALL_DIR} (--force)"
    kept_db_passwords=$(grep -E '^(WGW_DB_PASSWORD|MARIADB_PASSWORD|MARIADB_ROOT_PASSWORD)=' "${WGW_INSTALL_DIR}/${ENV_FILE}" 2>/dev/null || true)
    rm -rf "$WGW_INSTALL_DIR"
  fi

  mkdir -p "$WGW_INSTALL_DIR"

  # The compose project name is fixed, so a second install on the same host
  # (another directory) gets the first one's database and files. Say so.
  if [ -z "${kept_db_passwords:-}" ] && docker volume inspect "${COMPOSE_PROJECT_NAME:-wegotworkspace}_wgw-db" >/dev/null 2>&1; then
    log "Warning: Docker volumes of an earlier install (${COMPOSE_PROJECT_NAME:-wegotworkspace}_*) exist on this host; this install will use that data."
    log "  For a separate install, set COMPOSE_PROJECT_NAME to another name in the environment and in ${ENV_FILE}."
  fi

  if [ "$WGW_VERSION" = "latest" ] && [ "$(update_channel)" != "stable" ]; then
    WGW_VERSION=$(resolve_latest_version)
    log "Newest $(update_channel) release: ${WGW_VERSION}"
  fi

  fetch_asset "docker-compose.yml" "${WGW_INSTALL_DIR}/${COMPOSE_FILE}"
  fetch_env_example "${WGW_INSTALL_DIR}/${ENV_FILE}.example"
  save_setup_script

  write_env_from_example "${WGW_INSTALL_DIR}/${ENV_FILE}" "${WGW_INSTALL_DIR}/${ENV_FILE}.example"
  save_update_channel "${WGW_INSTALL_DIR}/${ENV_FILE}"
  apply_sqlite_profile "${WGW_INSTALL_DIR}/${ENV_FILE}"
  prompt_http_port
  apply_http_port "${WGW_INSTALL_DIR}/${ENV_FILE}"

  pull_images

  log "Starting stack..."
  compose up -d

  wait_for_health
  print_success
}

cmd_start() {
  check_docker
  install_dir_from_cwd
  [ -f "${WGW_INSTALL_DIR}/${COMPOSE_FILE}" ] || die "Not installed. Run install first."
  compose up -d
  wait_for_health
  print_success
}

cmd_stop() {
  check_docker
  install_dir_from_cwd
  [ -f "${WGW_INSTALL_DIR}/${COMPOSE_FILE}" ] || die "Not installed."
  compose down
  log "Stopped."
}

cmd_restart() {
  check_docker
  install_dir_from_cwd
  [ -f "${WGW_INSTALL_DIR}/${COMPOSE_FILE}" ] || die "Not installed."
  # `compose restart` keeps the old containers and their old config, so a
  # changed .env (port, bind, image) would not apply (#2755).
  compose up -d --force-recreate
  wait_for_health
  print_success
}

cmd_backup() {
  check_docker
  install_dir_from_cwd
  [ -f "${WGW_INSTALL_DIR}/${COMPOSE_FILE}" ] || die "Not installed."

  stamp=$(date +%Y%m%d-%H%M%S)
  backup_dir="${WGW_INSTALL_DIR}/backups/${stamp}"
  (umask 077 && mkdir -p "$backup_dir")

  log "Backing up volumes to ${backup_dir}..."
  cp "${WGW_INSTALL_DIR}/${ENV_FILE}" "${backup_dir}/env.backup" 2>/dev/null || true
  cp "${WGW_INSTALL_DIR}/${COMPOSE_FILE}" "${backup_dir}/docker-compose.yml" 2>/dev/null || true

  project=$(basename "$(cd "$WGW_INSTALL_DIR" && pwd)")
  load_env
  project="${COMPOSE_PROJECT_NAME:-${project}}"

  for vol in wgw-content wgw-api-storage wgw-install-config wgw-db; do
    full="${project}_${vol}"
    if docker volume inspect "$full" >/dev/null 2>&1; then
      docker run --rm \
        -v "${full}:/data:ro" \
        -v "${backup_dir}:/backup" \
        alpine:3.20 \
        tar czf "/backup/${vol}.tar.gz" -C /data .
      log "  ${vol} -> ${backup_dir}/${vol}.tar.gz"
    fi
  done

  load_env
  if [ "${COMPOSE_PROFILES:-mysql}" = "mysql" ]; then
    log "Dumping MySQL database..."
    compose exec -T db mariadb-dump \
      -u root \
      -p"${MARIADB_ROOT_PASSWORD:-wgw-root}" \
      "${MARIADB_DATABASE:-wgw}" >"${backup_dir}/wgw-database.sql" || \
      log "Warning: MySQL dump failed (is db running?)"
  fi

  log "Backup complete: ${backup_dir}"
}

cmd_status() {
  check_docker
  install_dir_from_cwd
  resolve_install_dir
  [ -f "${WGW_INSTALL_DIR}/${COMPOSE_FILE}" ] || die "Not installed. Run install first."

  load_env
  image="${WGW_IMAGE:-ghcr.io/wegotworkspace/wegotworkspace:${WGW_VERSION:-latest}}"
  tag=$(printf '%s' "$image" | sed 's/.*://')
  profiles="${COMPOSE_PROFILES:-mysql}"
  log "Install directory: ${WGW_INSTALL_DIR}"
  log "WGW_IMAGE: ${image}"
  log "Image tag: ${tag}"
  log "Compose profile: ${profiles}"

  url="$(http_base_url)/api/v1/health"
  if curl -fsS "$url" 2>/dev/null | grep -q '"status":"ok"'; then
    log "Health: ok (${url})"
  else
    log "Health: unavailable (${url})"
  fi
}

cmd_check() {
  install_dir_from_cwd
  resolve_install_dir
  [ -f "${WGW_INSTALL_DIR}/${COMPOSE_FILE}" ] || die "Not installed. Run install first."

  installed=$(image_tag_from_env)
  latest=$(resolve_latest_version)
  log "Update channel: $(update_channel)"

  if [ "$installed" = "latest" ]; then
    log "Installed tag is :latest (unpinned). Latest release: ${latest}"
    log "Run: bash setup.sh upgrade"
    return 0
  fi

  cmp=0
  semver_cmp "$installed" "$latest" || cmp=$?
  if [ "$cmp" -eq 0 ]; then
    log "Up to date (${installed})"
  elif [ "$cmp" -eq 1 ] || edge_skips "$latest" "$installed"; then
    log "Installed ${installed} is not older than published ${latest}"
  else
    log "${latest} available (installed: ${installed})"
    log "Run: bash setup.sh upgrade"
  fi
}

cmd_upgrade() {
  check_docker
  install_dir_from_cwd
  [ -f "${WGW_INSTALL_DIR}/${COMPOSE_FILE}" ] || die "Not installed. Run install first."

  target="${WGW_UPGRADE_VERSION:-}"
  if [ -z "$target" ] || [ "$target" = "latest" ]; then
    target=$(resolve_latest_version)
  fi
  target=$(normalize_semver "$target")

  installed=$(image_tag_from_env)
  # A channel switch (edge -> stable) can resolve to an older release.
  # Schema migrations only go forward, so never move back unasked.
  if [ -z "${WGW_UPGRADE_VERSION:-}" ] && [ "$installed" != "latest" ]; then
    cmp=0
    semver_cmp "$target" "$installed" || cmp=$?
    if [ "$cmp" -eq 2 ] || edge_skips "$target" "$installed"; then
      log "Installed ${installed} is not older than the $(update_channel) channel's ${target}."
      log "Staying on ${installed} until the channel catches up."
      save_update_channel "${WGW_INSTALL_DIR}/${ENV_FILE}"
      return 0
    fi
  fi

  if [ "$WGW_DRY_RUN" -eq 1 ]; then
    log "Dry run: would upgrade ${installed} -> ${target} ($(update_channel) channel)"
    log "  WGW_IMAGE=ghcr.io/wegotworkspace/wegotworkspace:${target}"
    log "  Steps: backup, pull, compose up -d, health check"
    return 0
  fi

  if ! confirm_upgrade "$target"; then
    log "Upgrade cancelled."
    exit 0
  fi

  log "Upgrading to ${target}..."
  cmd_backup

  env_path="${WGW_INSTALL_DIR}/${ENV_FILE}"
  save_update_channel "$env_path"
  if grep -q '^WGW_IMAGE=' "$env_path"; then
    sed_inplace "s|^WGW_IMAGE=.*|WGW_IMAGE=ghcr.io/wegotworkspace/wegotworkspace:${target}|" "$env_path"
  else
    printf '\nWGW_IMAGE=ghcr.io/wegotworkspace/wegotworkspace:%s\n' "$target" >>"$env_path"
  fi

  WGW_VERSION="$target"
  fetch_asset "docker-compose.yml" "${WGW_INSTALL_DIR}/${COMPOSE_FILE}"
  save_setup_script

  pull_images

  load_env
  [ -n "${WGW_HTTP_BIND:-}" ] || log "The web port listens on 127.0.0.1 only. Set WGW_HTTP_BIND=0.0.0.0 in .env to reach it from other machines."
  log "Recreating stack (migrator runs before web)..."
  compose up -d

  wait_for_health
  log "Upgrade to ${target} complete."
  print_success
}

cmd_logs() {
  check_docker
  install_dir_from_cwd
  [ -f "${WGW_INSTALL_DIR}/${COMPOSE_FILE}" ] || die "Not installed."
  compose logs -f
}

is_command() {
  case "$1" in
    install | start | stop | restart | status | check | upgrade | backup | logs | help) return 0 ;;
    *) return 1 ;;
  esac
}

is_version_arg() {
  case "$1" in
    "" | --*) return 1 ;;
    install | start | stop | restart | status | check | upgrade | backup | logs | help) return 1 ;;
    *) return 0 ;;
  esac
}

is_flag_arg() {
  case "$1" in
    --yes | --dry-run | --local) return 0 ;;
    *) return 1 ;;
  esac
}

parse_args() {
  cmd="install"
  while [ $# -gt 0 ]; do
    case "$1" in
      --sqlite)
        WGW_SQLITE=1
        shift
        ;;
      --version)
        [ $# -ge 2 ] || die "--version requires a value"
        WGW_VERSION=$2
        shift 2
        ;;
      --channel)
        [ $# -ge 2 ] || die "--channel requires a value"
        validate_channel "$2"
        WGW_CHANNEL_FLAG=$2
        shift 2
        ;;
      --upgrade)
        WGW_UPGRADE=1
        if is_version_arg "${2:-}"; then
          WGW_UPGRADE_VERSION=$2
          shift
        fi
        shift
        ;;
      --yes)
        WGW_YES=1
        shift
        ;;
      --dry-run)
        WGW_DRY_RUN=1
        shift
        ;;
      --local)
        WGW_LOCAL=1
        shift
        ;;
      --force)
        WGW_FORCE=1
        shift
        ;;
      -h | --help | help)
        usage
        exit 0
        ;;
      *)
        if is_command "$1"; then
          cmd=$1
          shift
          if [ "$cmd" = "upgrade" ]; then
            while [ $# -gt 0 ]; do
              if is_flag_arg "$1"; then
                case "$1" in
                  --yes) WGW_YES=1 ;;
                  --dry-run) WGW_DRY_RUN=1 ;;
                esac
                shift
              elif is_version_arg "$1"; then
                WGW_UPGRADE_VERSION=$1
                shift
              else
                break
              fi
            done
          fi
        else
          die "Unknown argument: $1 (try --help)"
        fi
        ;;
    esac
  done

  if [ "$WGW_UPGRADE" -eq 1 ]; then
    cmd="upgrade"
  fi

  case "$cmd" in
    install) cmd_install ;;
    start) cmd_start ;;
    stop) cmd_stop ;;
    restart) cmd_restart ;;
    status) cmd_status ;;
    check) cmd_check ;;
    upgrade) cmd_upgrade ;;
    backup) cmd_backup ;;
    logs) cmd_logs ;;
    *) usage; exit 1 ;;
  esac
}

# Release smoke and tests source this file (WGW_SETUP_LIB=1) and call
# apply_sqlite_profile. A normal install parses CLI args.
if [ "${WGW_SETUP_LIB:-0}" != 1 ]; then
  parse_args "$@"
fi
