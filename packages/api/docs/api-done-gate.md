# API done gate

Use this checklist before calling a greenfield API slice **done** or merging substantial `packages/api` work.

## One command

From the repo root:

```bash
pnpm test:api-done-gate
```

Full CI-quality stack (typegen drift, ESLint, Prettier/Pint, `tsc`, API done gate):

```bash
pnpm run ci:quality
```

Or inside `packages/api`:

```bash
composer done-gate
```

This runs, in order:

1. **File-size ratchet** — `packages/api/app` stays within the committed line-count baseline
2. **`greenfield:guard`** — no legacy patterns in `app/` (Flysystem, no `*Kernel`, etc.)
3. **PHPStan level 8** — `composer phpstan` (Larastan). Findings already listed in `phpstan-baseline.neon` are allowed. A finding that is not in the baseline fails the gate.
4. **Architecture tests** — bidirectional OpenAPI ↔ routes (`OpenApiRouteContractTest`) + guard smoke + autoload every `app/` class (`AutoloadAllAppClassesTest`; local smoke: `composer autoload-app-classes`)
5. **Full PHPUnit** — unit, feature, and storage suites

CI sharding (`DONE_GATE_SHARD`) runs PHPStan on shard 1 with the other contract steps. Later shards run their PHPUnit slice only.

## Parallel tests

Step 5 runs the test files with ParaTest, one process per CPU core (at most 8 by default). Each process has its own in-memory SQLite database. Set `DONE_GATE_PROCESSES` to choose the number; `DONE_GATE_PROCESSES=1` runs one plain PHPUnit process, as before.

Test files that talk to the IMAP test server share its seeded mailboxes, so they run after the parallel part in a single process (`scripts/phpunit-parallel.php` picks them out). A new test that needs a fixed path or another shared resource should make its own per-test copy (`uniqid()` in the path, as the fixtures in `tests/Support` do) so it can run next to other files.

On pull requests, CI skips the API gate when the change touches no file the API tests read (`tools/api-scope.mjs`). The merge queue and pushes to main always run it; the `run-full-ci` label runs it on a pull request.

## PHPStan baseline

`phpstan-baseline.neon` may only shrink. The done gate sums every `count:` and fails when that sum is higher than on `origin/main`. A missing file on `origin/main` is the initial baseline. Do not regenerate the file to clear new findings. Fix the code, then delete that finding's entry in the same pull request (remove the entry, or lower its count). There is no composer script that rewrites the baseline.

`tests/` is not analyzed. Tables created through `$this->wgw()` in `database/migrations/wgw` are invisible to Larastan; declare each column with `@property` (`packages/api/docs/sql-schema.md`).

Faster check (contract only, no feature suite):

```bash
composer done-gate:contract
```

CI runs the full gate (see `.github/workflows/ci.yml`).

## Reading the output

`composer done-gate` prints labeled steps and a final summary. **Exit code 0 = passed.**

PHPUnit may still print **"OK, but there were issues!"** — that means **deprecations**, not failing tests:

| Signal | Meaning |
|--------|---------|
| `.` | Test passed |
| `D` | Test passed but triggered a deprecation (details listed after the run) |
| `F` / `E` | Failure / error — gate should exit non-zero |

Common deprecations today:

- **PHPUnit metadata** — prefer `#[DataProvider]` attributes over `@dataProvider` docblocks.

More detail on demand:

```bash
composer done-gate -- --verbose          # testdox names on full suite
DONE_GATE_VERBOSE=1 composer done-gate
php vendor/bin/phpunit --display-deprecations --display-phpunit-deprecations
```

## What each layer means

| Layer | Enforces |
|-------|----------|
| **OpenAPI ↔ routes** | Every `routes/api.php` `/api/v1/*` route is in `openapi/openapi.json`, and every documented operation has a Laravel route (`OpenApiRouteContractTest`). |
| **SPA shell allowlist** | Every top-level path in `wegotworkspace-routes.tsx` is on `UiStaticServer::spaRoutePrefixes()` (`SpaShellRouteAllowlistTest`). Feature checklist: `FrontRoutingTest`. |
| **Feature tests** | Behavior for the domain you touched (happy path + main errors). Add or extend tests under `tests/Feature/{Domain}/`. |
| **greenfield-guard** | Implementation style: Services, Eloquent, `WgwStorage` — not legacy shims or raw file I/O in the wrong layers. |

**Contract parity ≠ code parity.** The spec is the HTTP contract; reimplement logic in Laravel Services. Do not copy deleted `packages/api/src/`.

## When implementing an endpoint

1. Edit **`openapi/openapi.json`** first (path + method + schemas).
2. Add route → Form Request → Resource → Service.
3. Add **`tests/Feature/...`** coverage (**write or extend failing tests before implementation** — see [`.agents/skills/testing/test-first.md`](../../../.agents/skills/testing/test-first.md)).
4. Run **`composer done-gate`** (or at least Architecture + your feature tests).

Regenerate types when the spec changes:

```bash
pnpm --filter @wgw/openapi-types typegen
pnpm --filter @wgw/openapi-types typegen:check   # fail if generated files are stale
```

## Out of scope for this gate

- **WebDAV / UI** (`routes/web.php`, Sabre, static shells) — separate smoke/e2e paths.
- **Playwright API e2e** — `pnpm test:api-e2e:docker` locally after the gate (not run in CI).
- **OpenAPI TypeScript drift** — `pnpm check:api-types` in CI.

## Definition of done (whole REST API)

- `composer done-gate` green
- `pnpm check:api-types` green
- No `packages/api/src/` or `packages/api/legacy/` in the tree
- Feature coverage per OpenAPI tag is acceptable for production (ongoing; gate does not count tests per tag yet)
