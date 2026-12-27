# Environment files

Three layers — keep secrets in one place per runtime.

| File | Loaded by | Purpose |
|------|-----------|---------|
| **`.env`** (repo root) | `tools/with-root-env.sh` → pnpm/turbo scripts | Release signing, `VHOST_DOMAIN`, dev-only flags (`WGW_DISABLE_LOGIN_THROTTLE`). Supports shell expansion (`$(cat …)`). |
| **`packages/api/.env`** | Laravel (`public/index.php`) | `APP_KEY`, database, mail, JWT, `WGW_*` API behavior. **This is the API runtime.** |
| **`.env.local`** (repo root) | Vite / Storybook | `VITE_*` and `WGW_PROXY_TARGET` for Live API stories and Vite dev. Copy from `packages/apps/.env.example`. |

## Rules

1. **Do not copy `APP_KEY` or DB credentials into the repo root** — Laravel reads `packages/api/.env` only.
2. **Do not copy Laravel secrets into `.env.local`** — the browser bundle must not see them; use `VITE_WGW_DEV_USERNAME` / `VITE_WGW_DEV_PASSWORD` for Storybook login only.
3. **`pnpm dev` / `pnpm dev:ui` / `pnpm preview` / `pnpm release` / `pnpm release:publish`** load root `.env` via `tools/with-root-env.sh`; the PHP API still uses `packages/api/.env` whether it runs on the host (`pnpm dev:api`) or in Docker (mount + entrypoint copy on release sync only).
4. After changing **`packages/api/.env`**, restart PHP (or `pnpm docker:up` again) so Laravel picks up changes.

## First-time API env

```bash
cp packages/api/.env.example packages/api/.env
# Local dev: the example ships production-safe defaults. Set these in your own .env:
#   APP_ENV=local
#   APP_DEBUG=true
# Optional, local only: WGW_DISABLE_LOGIN_THROTTLE=1
php artisan key:generate --working-dir packages/api   # or set APP_KEY manually
bash packages/api/scripts/generate-jwt-keys.sh          # RS256 keys for auth/token
```

`packages/api/.env.example` sets `APP_ENV=production` and `APP_DEBUG=false` so ZIP and Docker installs do not boot in debug with login throttling off. Local dev must set `APP_ENV=local` and `APP_DEBUG=true` in its own `.env`. Login and password-reset throttling stay on unless `WGW_DISABLE_LOGIN_THROTTLE=1`.

`pnpm dev:api` loads **repo-root** `.env` via `tools/with-root-env.sh` before the PHP trap script. **Laravel reads `packages/api/.env` only** — put JWT paths and `APP_KEY` there, not in the repo root. Turbo does not run the API.

WeGotWorkspace **runtime** data uses `WGW_*` keys in `packages/api/.env` (loaded into `config/wgw.php` and `database.connections.wgw` via `WgwServiceProvider`).  
`DB_*` in the same file is for **Laravel framework** storage (sessions/cache when using database drivers).  
`wgw-content/` holds SQLite, files, and JWT keys.

| Prefix | Purpose |
|--------|---------|
| `WGW_DATA_DIR`, `WGW_DB_*`, `WGW_UPDATE_FEED_URL` | Post-install runtime (written by installer or legacy migrator) |
| `WGW_DB_SQLITE_JOURNAL_MODE` | SQLite journal mode for the WGW database: `wal` (default) or `delete` for a database on a network share, or in a folder Docker Desktop on macOS shares into a container (`compose.dev.yml` sets `delete`). Stored in the database file; see [INSTALL.md § SQLite database files](../INSTALL.md#sqlite-database-files). |
| `WGW_UPDATE_CHANNEL` | Update channel: `stable` (default), `beta`, or `edge`. On ZIP installs it is the default until an admin picks a channel in Admin → Updates, which is stored in the database. Docker always reads it from the compose `.env`. A `WGW_UPDATE_FEED_URL` other than the stable default overrides the channel. |
| `WGW_INSTALL_*` | Pre-install first-run / headless install autofill (Docker `api.env` seed) |
| `WGW_MCP_PUBLIC_ORIGIN` | **Local only.** Public tunnel origin for MCP OAuth discovery and Admin Connection URL (no trailing slash). Ignored when `APP_ENV=production`. Each developer uses their own ngrok (or similar) host — do not commit a live URL. |
| `DB_*` | Laravel default connection (sessions, cache, queue — not WGW app data) |

### Apache / shared hosting

`.env.example` defaults to `SESSION_DRIVER=file`, `CACHE_STORE=file`, and `QUEUE_CONNECTION=sync` so a host does not need `packages/api/database/database.sqlite`.  
In-place updates **preserve** an existing `packages/api/.env`, session files, and logs. Update backups do **not** include `.env` or `APP_KEY`, so a downloaded backup cannot decrypt fields encrypted with `APP_KEY`. Older backups that still hold `packages-api.env` lose it before they are downloaded. The updater keeps its own copy of `.env` in `updates/env-backup/` in the data folder until the update succeeds; after a failed file swap that copy stays for recovery. Only the two newest update backups are kept. Keep a host-level backup of `.env` anyway.

Password reset delivery runs after the HTTP response via Laravel `defer()`. That stays off the client clock only when the SAPI finishes the request (`fastcgi_finish_request` or `litespeed_finish_request`). A mod_php host has neither, including the shipped Docker images; LiteSpeed and PHP-FPM finish the request. Output compression on that path can make the timing difference visible again.

### Database-backed Laravel drivers (optional)

To use `SESSION_DRIVER=database` or `CACHE_STORE=database`, also set `SESSION_CONNECTION=wgw` and `DB_CACHE_CONNECTION=wgw`. The WGW database has those tables, so app servers sharing it share sessions, cache and locks.
Rate limit counters follow `CACHE_STORE` unless `CACHE_LIMITER` names another store, so `CACHE_LIMITER=file` keeps them off the database at the cost of each server counting on its own.

### Scheduler (reminders and Web Push)

Shared hosting and production Docker must run `php artisan schedule:run` every minute. Registered commands: `wgw:notify:due-alarms`, `wgw:notify:vapid-sweep`. There is no `queue:work` daemon. A meeting start (`meet.started`) does not wait for the scheduler: its Web Push goes out right after the request, on the same PHP worker (at most 20 subscriptions, 1.5 s; `WGW_PUSH_URGENT_MAX_SUBSCRIPTIONS` and `WGW_PUSH_URGENT_TIMEOUT_MS` exist for load tests only). The scheduler sends whatever that left.

```cron
* * * * * php packages/api/artisan schedule:run >> /dev/null 2>&1
```

Local Docker (`compose.dev.yml`) and the install compose files ship a `scheduler` sidecar with the same loop. Optional VAPID override in `packages/api/.env`:

```bash
# Uncomment a KEY= line only — never paste a bare email.
# WGW_VAPID_SUBJECT=mailto:noreply@example.com
# WGW_VAPID_PUBLIC_KEY=
# WGW_VAPID_PRIVATE_KEY=
```

If unset, keys are generated into `wgw-content/keys/vapid-public.txt` and `vapid-private.txt` (`php artisan wgw:vapid-keys`).

## Storybook Live API

```bash
cp packages/apps/.env.example .env.local
# set VITE_WGW_DEV_USERNAME / VITE_WGW_DEV_PASSWORD
# WGW_PROXY_TARGET=http://127.0.0.1:9080   # default for pnpm dev / dev:api
# WGW_PROXY_TARGET=https://wegotworkspace.localhost   # when using pnpm docker:up:https only
# WGW_VITE_DEV_PORT=5174        # optional; multiple worktrees (default 5173)
# WGW_VITE_PREVIEW_PORT=4174    # optional; multiple worktrees (default 4173)
```

See [`dev-layout.md`](dev-layout.md) for the default dev commands.
