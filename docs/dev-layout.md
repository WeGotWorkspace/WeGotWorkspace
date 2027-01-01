# Development layout (source vs install runtime)

## Three layers

| Path | What it is | Built? |
|------|------------|--------|
| `packages/api` | Laravel **API app** (REST, WebDAV). Composer only — not a pnpm workspace package | `composer install` only |
| `packages/openapi-types` | Generated TypeScript from the OpenAPI spec (`@wgw/openapi-types`) | `turbo run typegen` |
| `packages/apps` | UI **source** (Vite dev / build → `packages/apps/dist/`) | `vite dev` or `vite build` |
| `apps/wegotworkspace` | **Install shell** — `index.php`, `wgw-content/` (runtime data; `WGW_*` in `packages/api/.env`) | No code copies in day-to-day dev |

Turborepo owns JavaScript (`packages/apps`, `packages/openapi-types`, `tools/mcp-server`). Composer owns Laravel. `pnpm build` runs the JS graph, then `composer prune` and the sync scripts that copy into the install tree. That sync is for shipping, not for editing.

## Default dev (Docker-free)

```bash
pnpm dev
```

| Service | URL | Notes |
|---------|-----|-------|
| Full app (HMR) | http://127.0.0.1:5173 | Vite dev server; proxies `/api/v1` → `:9080`. Registers the injectManifest service worker on localhost so Web Push can arrive. |
| API (host PHP) | http://127.0.0.1:9080 | Health: `/api/v1/health`. `packages/api/scripts/dev-php-server.sh` (not a Turbo task) |
| Storybook (opt-in) | http://127.0.0.1:6006 | `pnpm dev:storybook`. Not started by `pnpm dev` |

The API task runs `packages/api/scripts/dev-php-server.sh`, which traps `SIGINT`/`SIGTERM` and stops the `php -S` process when you exit `pnpm dev` or `pnpm preview` (Ctrl+C). If `:9080` stays bound after a crash, find the listener with `lsof -nP -iTCP:9080 -sTCP:LISTEN` and stop it manually.

`pnpm dev` runs `wgw:dev-install` first (idempotent), then starts the PHP trap script and Turbo (`typegen:watch` + Vite) together. Storybook stays opt-in. On a fresh clone that bootstraps `packages/api/.env` (from `.env.example`), `wgw-content/db.sqlite`, the `admin` user (password `storybook-dev`, overridable via `WGW_DEV_USERNAME` / `WGW_DEV_PASSWORD`), a second user `member` (same password, display name Member, not an admin), a Team `team` ("Team") with both users, created once and then left alone, JWT keys under `apps/wegotworkspace/wgw-content/keys/` (gitignored), hundreds of sample calendar events on admin's `default` / `home` / `work` calendars, ~1000 VJOURNAL notes across `notes-general` / `notes-dev-work` / `notes-dev-ideas`, and 1000 vCard 4.0 contacts in admin's personal address book (`default`). Group address books are not seeded. Seeded contacts are not in the search index; an admin reindexes from Admin → Search, or with the JMAP call `AdminJob/set` `create: { job: { kind: "search_reindex" } }` (`urn:wgw:jmap:admin`). OpenAPI typegen watch runs alongside. Existing local installs get the same seed rows, and `member` if that account is missing, on the next `pnpm dev` (seed rows skip if already present). A `member` password you already changed is left alone. `member` does not get the sample calendar or notes catalog. Re-seed admin's calendars, notes, and contacts with `pnpm seed` (`php packages/api/artisan wgw:seed-dev`), or per app: `pnpm seed:calendars` / `pnpm seed:notes` / `pnpm seed:contacts` (`--force` recreates). Profiles: `--profile=full` (default) or `compact`; contacts also accepts `--profile=large` (5040 cards) and `--count=` (at least 6). Env overrides: `WGW_DEV_SEED_CALENDAR_PROFILE` / `WGW_DEV_SEED_NOTES_PROFILE` / `WGW_DEV_SEED_CONTACTS_PROFILE`. Seeders refuse `APP_ENV` other than `local`/`testing`, `WGW_INSTALL_CHANNEL` of `docker` or `zip`, and any tree without a parent `pnpm-workspace.yaml`, so production, Docker-channel, and ZIP-extract installs stay empty.

## Docker API (optional)

```bash
pnpm docker:up
# Docker already binds :9080. `pnpm dev` would start a second PHP server.
pnpm exec turbo run typegen:watch dev:app --filter=@wgw/openapi-types --filter=@wgw/apps
```

Or run Storybook alone: `pnpm dev:storybook`.

HTTPS / WebDAV hostname: [`docker/README.md`](../docker/README.md).

## Host PHP instead of Docker

```bash
pnpm dev          # API :9080 + Vite app :5173 + typegen watch
pnpm dev:api      # API only (dev-php-server.sh)
pnpm dev:storybook # Storybook only
pnpm dev:ui       # alias for `pnpm dev`
```

Host API uses PHP’s built-in server on **http://127.0.0.1:9080** (`packages/api/scripts/dev-php-server.sh` via install shell `apps/wegotworkspace/index.php`). It also runs `wgw:schema-migrate` before listening.

**First-time host API setup** (once per clone):

```bash
cp packages/api/.env.example packages/api/.env
# Local dev: set APP_ENV=local and APP_DEBUG=true in packages/api/.env
# Optional: WGW_DISABLE_LOGIN_THROTTLE=1
php artisan key:generate --working-dir packages/api
bash packages/api/scripts/generate-jwt-keys.sh
# Ensure packages/api/.env has WGW_API_JWT_*_PATH (see .env.example)
pnpm dev:api
curl -s http://127.0.0.1:9080/api/v1/health
```

JWT keys live in `packages/api/storage/app/jwt/` (gitignored) when using `generate-jwt-keys.sh`. `pnpm dev` / `pnpm preview` bootstrap also creates install-tree keys under `wgw-content/keys/`. See [`env.md`](env.md) and [`packages/api/docs/api-auth.md`](../packages/api/docs/api-auth.md).

## Preview (built UI, no HMR)

```bash
pnpm preview
```

Builds apps (`vite build`), starts host PHP API on `:9080`, and serves the bundle via `vite preview` on **http://127.0.0.1:4173** with the same `/api/v1` proxy. Use this to exercise the **production** PWA precache and offline contacts against a host API. Web Push on `pnpm dev` (http://127.0.0.1:5173) uses the same custom SW without the production navigation fallback, so Vite HMR is not served from Workbox.

**Service worker: shell first (#3275).** The production worker installs only the app shell: `index.html`, the entry chunk with its static imports and CSS, the fonts that CSS uses, and `app-icons/`. `scripts/sw-shell-entries.ts` reads that set from the build and flags it in the precache manifest. Any other precached file is answered from the network and cached the first time a page asks for it. Once the page has settled, the worker fetches the rest of the manifest in the background, so every app opens offline after one online visit (#1628) once that fill is done. The fill runs two requests at a time, each followed by a 10 s pause, which is at most 12 requests a minute. It waits until the app has made no request of its own (polls do not count) for 5 s, holds while the traffic governor's brake is on, and stops when the connection goes away or a newer worker is installing or waiting: Chrome activates a new version only once the old worker has no open event, and the fill holds one (`SHELL_FILL_PACE` in `src/lib/offline/core/sw-shell-fill.ts`). To see how far it is, post `{ type: "wgw-shell-fill", action: "status" }` to `navigator.serviceWorker.controller` with a `MessagePort`; the answer has `done`, `cached` and `total`. The PWA e2e build (`playwright.pwa.config.mjs`) sets `VITE_WGW_SW_FILL_PAUSE_MS=200` so its specs can wait for the fill.

Manual split (same result as `pnpm preview`):

```bash
pnpm dev:api   # terminal 1 → http://127.0.0.1:9080 (health: curl -s http://127.0.0.1:9080/api/v1/health)
cp packages/apps/.env.example .env.local   # once; set VITE_WGW_DEV_* credentials
pnpm --filter @wgw/apps run build && pnpm --filter @wgw/apps run preview   # terminal 2 → :4173
```

- Browser loads **http://127.0.0.1:4173**; `wgwFetch` uses relative **`/api/v1`** (`VITE_WGW_API_BASE_URL` in `.env.local`).
- Vite preview proxies **`/api/v1` → `WGW_PROXY_TARGET`** (default **`http://127.0.0.1:9080`**).

`preview:bootstrap` runs the same `wgw:dev-install` step as `pnpm dev` (see above). To regenerate keys only:

```bash
php packages/api/artisan wgw:jwt-keys
```

To re-run the full dev bootstrap manually:

```bash
php packages/api/artisan wgw:dev-install
pnpm seed                                 # calendars + notes + contacts (also runs from wgw:dev-install)
# or: pnpm seed:notes / pnpm seed:calendars / pnpm seed:contacts
# or: php packages/api/artisan wgw:seed-dev notes --force
# or: php packages/api/artisan wgw:contacts:seed-dev --profile=large
# or: php packages/api/artisan wgw:contacts:seed-dev --count=200
```

See [`packages/api/docs/api-auth.md`](../packages/api/docs/api-auth.md) for env overrides (`WGW_API_JWT_*`).

**Login (`POST /api/v1/auth/token`) prerequisites:**

1. **API running** — `pnpm dev:api` in a separate terminal; `curl -s http://127.0.0.1:9080/api/v1/health` must return `200`.
2. **Laravel env** — `cp packages/api/.env.example packages/api/.env`, then set `APP_ENV=local` and `APP_DEBUG=true` (optional: `WGW_DISABLE_LOGIN_THROTTLE=1`), and `php artisan key:generate --working-dir packages/api`.
3. **Install data** under `apps/wegotworkspace/` — `packages/api/.env` with `WGW_*`, `wgw-content/db.sqlite`, and `wgw-content/keys/api-jwt-{private,public}.pem` (created by the web installer, or copy from an existing install / run `tools/setup-storybook-live-api.sh` after install).
4. **Preview env** — repo-root `.env.local` from `packages/apps/.env.example` with `VITE_WGW_USE_LIVE_API=1` and credentials matching your install user.

If the API is down, the preview proxy returns **502** with `code: proxy_backend_down` (not a Laravel 500). When the API is up but JWT keys are missing, `/auth/token` returns **503** `config_error`.

## Environment files

See [`env.md`](env.md) — root `.env` (tooling), `packages/api/.env` (Laravel), `.env.local` (Vite / Storybook proxy).

### Multiple worktrees (port conflicts)

Default ports are **5173** (dev) and **4173** (`pnpm preview`). Vite uses `strictPort: true`, so a second clone fails if those ports are already bound.

Set predictable per-worktree ports in **`.env.local`** (copy from `packages/apps/.env.example`):

```bash
# Example: second git worktree on the same machine
WGW_VITE_DEV_PORT=5174
WGW_VITE_PREVIEW_PORT=4174
```

Restart `pnpm dev` or `pnpm preview` after changing ports. Single-worktree setups can omit these — defaults stay `:5173` / `:4173`.

**Edit the same worktree you run `pnpm dev` in.** Git worktrees share history but not working files — each clone has its own `packages/apps/src/`. Saving in one worktree does not affect Vite running in another.

## UI smoke e2e (Playwright)

Mock-tier specs load Storybook stories — no live API. CI job `apps-e2e` runs them against a Storybook static build.

```bash
pnpm test:apps-e2e
```

Starts Storybook on **:6006** (`pnpm dev:storybook`, or a Storybook you already started). Specs live in `packages/apps/e2e/`. With Storybook already running:

```bash
WGW_APPS_E2E_NO_SERVER=1 pnpm test:apps-e2e
```

Live-app specs drive the real API (`playwright.live.config.mjs`). Run them locally with:

```bash
pnpm --filter @wgw/apps test:e2e:live
```

The same five specs run nightly in `.github/workflows/nightly-live-e2e.yml` (03:00 UTC, plus manual `workflow_dispatch`). That workflow is not a pull-request check.

This smoke is not part of `pnpm test:apps-done-gate` (see [apps-done-gate.md](../.agents/skills/testing/apps-done-gate.md)).

## Mental model

- **`packages/*`** = where you edit.
- **`apps/wegotworkspace`** = install shell (config + data + front door), not a second API codebase.

## Architecture docs

Cross-cutting product/protocol decisions live under [`docs/architecture/`](architecture/). Start with [Tasks module](architecture/tasks.md) ([#330](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/330)) for v0.9 Calendar/Tasks work, and [suite notify](architecture/suite-notify.md) ([#741](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/741)) for the inbox / VAPID pipeline. API conversion detail stays under `packages/api/docs/<domain>/`.
