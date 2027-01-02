# API testing (PHPUnit)

## Gate

A domain is **not done** until feature tests pass for its routes without calling legacy handlers, and **`composer greenfield:guard`** passes.

## Required

- Feature test per controller/route (status + JSON vs OpenAPI / captured fixtures)
- Unit tests for services and non-trivial repositories
- Database-backed tests extend **`Tests\Support\WgwDatabaseTestCase`** (Laravel `RefreshDatabase` on the `wgw` connection)
- Factories in `database/factories/` (`UserFactory`, `PrincipalFactory`, `GroupMemberFactory`, `AppSettingFactory`)
- `SeedsWgwIdentity` on `WgwDatabaseTestCase` (`seedWgwUser()`, `seedWgwGroup()`, `addPrincipalToGroup()`) — avoid hardcoded IDs
- `ConfiguresAppSettings` on `WgwDatabaseTestCase` (`setAppSetting()`, `setAppSettings()`)
- File features: `Storage::fake('wgw_files')` (and `wgw_notes` only if a test still touches leftover `.notes` trees) — no manual `$tmpDir` unless configuring fake disk root

## Contract checks

Every `/api/v1` response a test gets through `$this->get()`, `postJson()` and friends is checked against the OpenAPI contract (`Tests\TestCase::call()` → `tests/Support/Contract/`, #3083):

- The status code must be documented for the operation (or a `4XX` / `default` response).
- A JSON body must match the response schema, `$ref`s included. OpenAPI 3.1 schemas are JSON Schema 2020-12; `opis/json-schema` validates them.

A mismatch fails the test with the path, status and the first JSON pointer that is off. Fix the response or the contract; do not add to the baseline. `tests/Support/Contract/contract-baseline.json` holds the debt from when the check started:

- `mismatches`: "METHOD path status" keys allowed to mismatch for now.
- `uncovered`: operations no test calls with a 2xx answer.

Contract coverage runs in CI on the `api-coverage` job, over all shards together: `php scripts/contract-coverage.php build/contract --check`. It fails when a new operation has no 2xx call in any feature test, and when a baseline entry is stale (covered now, or matching now). Remove stale entries; the list only shrinks.

Locally:

```bash
WGW_CONTRACT_RECORD=/tmp/contract vendor/bin/phpunit
php scripts/contract-coverage.php /tmp/contract
```

The second command lists which operations are covered, which only answer 4xx/5xx in tests and which are never called.

## `WgwDatabaseTestCase`

Most API and model tests extend `tests/Support/WgwDatabaseTestCase.php`:

- Runs `migrate:fresh` **once** against `database/migrations/wgw` on connection `wgw`
- Wraps each test in a transaction on `wgw` (rollback between tests)
- Calls `WgwTestDatabase::configureConnection()` so SQLite `:memory:` is the default and `WGW_TEST_DRIVER=mysql` still works
- Mixes in `InteractsWithWgwBearerTokens` for JWT helpers (`issueBearerToken()`, `issueBearerTokenFor()`, `withBearer()`, `bearerHeaders()`)

PHPUnit sets `DB_CONNECTION=wgw` and `WGW_DB_DATABASE=:memory:` in `phpunit.xml`.

## CI tiers (tiered MySQL strategy)

DB tests run on SQLite by default and on MySQL via `WGW_TEST_DRIVER=mysql`. CI splits MySQL coverage into a fast PR tier and a full safety net:

| Tier | Trigger | Command | Scope |
|------|---------|---------|-------|
| SQLite full | every PR / push (`api-quality`) | `composer done-gate` | entire suite on SQLite |
| MySQL parity subset | merge queue / push (`api-mysql`); a PR only with the `run-full-ci` label | `composer test:mysql:parity` | `MySQLParity` testsuite (~525 tests) on MySQL |
| MySQL full | `main` push + nightly cron (`ci-mysql-full.yml`) | `composer test:mysql:shard` (3 shards) | entire suite on MySQL |

`MySQLParity` is a dedicated `<testsuite>` in its own config `phpunit-mysql-parity.xml` (class-level `#[Group]` does **not** propagate to `WgwDatabaseTestCase` subclasses in PHPUnit 11, so a testsuite — not a group — is the source of truth; a separate config keeps the overlapping selection out of the default `phpunit.xml` runs, which would otherwise emit "file already added to another suite" warnings). It captures every `WgwDatabaseTestCase` descendant plus `WgwSchemaParityTest` and the installer MySQL install test. New DB-backed feature tests under `tests/Feature` are included automatically; DB-backed tests added elsewhere (e.g. `tests/Unit`) must be added to the `MySQLParity` testsuite, and its `<php>` env block must mirror `phpunit.xml`. Never narrow the SQLite gate or drop full MySQL coverage on main/nightly.

### Parallel sharding (PR wall-clock)

Both tiers run as GitHub Actions matrices to cut PHPUnit wall-clock: `api-quality` in 2 shards, `api-mysql` in 4. `scripts/phpunit-shard.php` resolves a phpunit config's testsuite files, sorts them, and assigns them round-robin to N shards (so adding tests rebalances automatically; full union with no overlap).

- **`api-quality`** sets `DONE_GATE_SHARD=I/N` on the Composer process. `done-gate.php` reads it: shard 1 still runs greenfield-guard, PHPStan level 8 (committed baseline), and the Architecture suite; every shard runs its slice of unit/feature/storage. Unset locally → full gate. Each run spreads its test files over the CPU cores with ParaTest (`DONE_GATE_PROCESSES`, `1` = plain PHPUnit); IMAP-server tests run after that in one process. On pull requests the job skips its gate when `tools/api-scope.mjs` finds no API input in the diff. Turbo does not run this gate.
- **`api-mysql`** sets `WGW_PHPUNIT_SHARD=I/N` and runs `composer test:mysql:parity:shard`, which shards the `MySQLParity` testsuite.
- Branch protection still requires only `build`; it `needs` both quality jobs, and a `needs` on a matrix job waits for all legs. No required-check rename.

**Exceptions** (do not extend `WgwDatabaseTestCase`):

- **Installer** tests — exercise first-run DB creation from an empty install tree
- **Migrator** tests — seed legacy schema versions and assert incremental upgrades
- Pure unit tests with no database

## Architecture tests

`tests/Architecture/GreenfieldArchitectureTest.php` and `scripts/greenfield-guard.php` enforce:

- No legacy handlers, `Paths`, or raw file I/O in domain layers
- Domain services do not use `DB::connection('wgw')->table()`
- All `app/Models/*.php` use `UsesWgwConnection`
- No runtime `ALTER TABLE` DDL in domain services

`tests/Architecture/SpaShellRouteAllowlistTest.php` enforces that every top-level path in `wegotworkspace-routes.tsx` appears on `UiStaticServer::spaRoutePrefixes()`. Feature checklist: `FrontRoutingTest`. When adding `/share`-style routes, update both — see [api/SKILL.md](SKILL.md) § SPA shell routes. This is not Playwright e2e.

## Mail

Assert `{ error, message }` shape where contract requires it.
