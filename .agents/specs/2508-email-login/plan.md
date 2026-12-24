# Sign in with email address or username

## Goal
Sign in with an email address as well as a username, on every password path, without making email the identity. Delivered in two chunks: first make email unique, then resolve it at sign-in.

## Budget
Draws from the auth and Admin budget in `packages/api`: a medium change in two chunks; displaces nothing planned. No new dependency, no new table.

## Non-goals
- Federated or cross-workspace sign-in.
- Email links or codes.
- Renaming or reformatting usernames.

## What exists
- Password lookup is by `username` only in DAV basic auth. `path: packages/api/app/Dav/Auth/SabrePdoBasicAndCookieAuth.php:66`
- Web token sign-in validates the typed name through one class that builds a PDO basic-auth check. `path: packages/api/app/Services/Auth/SabreCredentialValidator.php:18` JMAP has no password sign-in of its own; it uses tokens from the web sign-in.
- Password recovery has its own private lookup: username first, then `LOWER(email)`, taking the first match. `path: packages/api/app/Services/Auth/PasswordRecoveryService.php:116`
- Every sign-in path calls the rate limiter before the password check, keyed by the typed name: `path: packages/api/app/Services/Auth/AuthTokenService.php:47`, `path: packages/api/app/Http/Controllers/Mcp/OAuthSessionController.php:54`, `path: packages/api/app/Dav/Auth/SabrePdoBasicAndCookieAuth.php:37`, `path: packages/api/app/Services/Meet/MeetRequestAuth.php:72`
- Token sign-in passes the typed `username` into the auth token service; the request field is `username`, max 190. `path: packages/api/app/Http/Requests/Api/V1/AuthTokenRequest.php:22`
- MCP OAuth sign-in looks the user up by typed `username`. `path: packages/api/app/Http/Controllers/Mcp/OAuthSessionController.php:58`
- Rate limits are keyed by username. `path: packages/api/app/Services/Auth/LoginRateLimiter.php:37`, `path: packages/api/app/Services/Auth/LoginRateLimiter.php:66`
- `principals.email` is nullable and has no unique index; only `uri` is unique. `path: packages/api/database/migrations/wgw/2026_06_06_000010_wgw_create_core_identity_tables.php:26`
- Nothing checks email uniqueness: admin update and the self-service profile write the value as given, and create goes through the installer seeder, which leaves the email as given. `path: packages/api/app/Services/Admin/AdminUserProvisionerService.php:123`, `path: packages/api/app/Services/Settings/UserProfileService.php:20`, `path: packages/api/app/Services/Installer/InstallerSeeder.php:31`
- Validation errors are `InvalidArgumentException` mapped to HTTP 400 `bad_request`. `path: packages/api/app/Http/Controllers/Api/V1/Admin/UsersController.php:31`
- Usernames are already restricted to lowercase letters, digits, `_` and `-`, so they never contain `@`. `path: packages/api/app/Services/Admin/AdminUserProvisionerService.php:230`
- The installer defaults an empty email to `<username>@localhost`. `path: packages/api/app/Services/Installer/InstallerSeeder.php:31`
- Team admins are rows in a table with `username`. `path: packages/api/database/migrations/wgw/2026_11_19_000960_wgw_create_team_admins.php:23`
- Pending wgw migrations run through `WgwSchemaMigrator::migrate()`, called by the artisan command, the ZIP updater and the installer. `path: packages/api/routes/console.php:49`, `path: packages/api/app/Services/Update/UpdateRunner.php:379`, `path: packages/api/app/Services/Installer/InstallerDatabaseInstaller.php:62`
- Calendar delivery already matches principals by `lower(email)`. `path: packages/api/app/Services/Calendars/CalendarPrincipalAddresses.php:62`

## Considered
Considered: adding an `email` column on `users` and a second login table — rejected, `principals.email` already holds the address and a second copy would drift. Considered: accepting the first match on duplicates, as password recovery does today — rejected, it signs the wrong person in; the new resolver replaces the recovery lookup. Considered: a migration that halts the upgrade on duplicate emails, or one that only warns an admin — rejected, self-hosted upgrades must not stop on data an admin has to fix, and a role rule resolves it without anyone acting. Considered: making email the primary identifier — rejected, federation and renames need a stable username. Chosen: resolve email → username at each edge, keep username as identity.

## Affected packages
- packages/api
- packages/apps (sign-in label, duplicate-email message, email field hint)

## Dependencies
1. Chunk A (unique email) before chunk B (sign in with email). B relies on a single-valued email lookup.

## Open decisions
None — every choice is made. Duplicate emails, if any exist, are resolved by role: org admin over team admin over member, the others get an empty email; ties go to the lowest `users.id` (decided by the product lead, 2026-12-01).

## Invariants
- Signing in with a username keeps working on every path. A wrong change breaks DAV, web, JMAP, Meet and MCP sign-in for everyone. Proof: `path: packages/api/tests/Feature/Auth/LoginBehaviorTest.php`
- Rate limiting still stops repeated wrong tries when the typed identifier alternates between username and email. A wrong change lets an attacker double their tries. Proof: `path: packages/api/tests/Feature/Auth/EmailLoginRateLimitTest.php` assertion `alternating_identifiers_share_one_limit`
- A duplicate or ambiguous email never signs anyone in. A wrong change signs in the wrong account. Proof: `path: packages/api/tests/Feature/Auth/EmailLoginTest.php` assertion `ambiguous_email_is_rejected`
- Upgrading an instance with duplicate emails does not halt. A wrong change stops the ZIP updater or Docker start on existing data. Proof: `path: packages/api/tests/Feature/Auth/EmailUniqueMigrationTest.php` assertion `duplicates_and_index_failure_leave_index_off_and_do_not_throw`. The merge-blocking upgrade e2e job in CI covers the real upgrade.
- After chunk A, main still works without chunk B: sign-in by username only, email just unique. Proof: `cmd: cd packages/api && php artisan test tests/Feature/Auth tests/Feature/Admin tests/Feature/Settings`
- DAV clients that sign in with an email still get the `principals/<username>` principal. A wrong change gives them an unknown principal URL. Proof: `path: packages/api/tests/Feature/Dav/EmailLoginDavTest.php` assertion `principal_is_username`

## Chunks

### Chunk A: Unique email
- **Skill:** api, security
- **Inputs:** email has no uniqueness today — `path: packages/api/app/Services/Admin/AdminUserProvisionerService.php:123`; no unique index — `path: packages/api/database/migrations/wgw/2026_06_06_000010_wgw_create_core_identity_tables.php:26`
- **Done when:** one normalizer (trim, lowercase, empty to `NULL`) is used by admin update, self-service profile and the installer seeder; admin create, admin update and profile reject an address in use with 400 `bad_request` and a clear message; the installer default `<username>@localhost` is skipped when taken; the migration normalizes every row (`lower(trim)`, `''` to `NULL`), then tries to add `uniq_principals_email`; duplicate emails are resolved by role as the spec describes, from tables only (no models), ties to the lowest `users.id`, cleared emails logged and printed by `wgw:email:enforce-unique`; a failed index creation never throws, leaves the index off with a log line and is retried inside `WgwSchemaMigrator::migrate()` (shared by the artisan command, the ZIP updater and the installer) and by the command; OpenAPI describes the 400 response; a short hint on the email field (UI in `packages/apps`) says sign-in by email follows the new address; feature tests cover create, update, profile, case variants, empty email, the `@localhost` default, role precedence (org admin, team admin, member), ties and a failed index creation
- **Verify with:** `cd packages/api && composer done-gate` (or CI shards) and `gh issue view 2508` AC via verify-issue
- **Parallel with:** none

### Chunk B: Sign in with email
- **Skill:** api, security, apps-ui
- **Inputs:** every path takes a typed username and limits before checking — `path: packages/api/app/Dav/Auth/SabrePdoBasicAndCookieAuth.php:37`, `path: packages/api/app/Services/Auth/AuthTokenService.php:47`, `path: packages/api/app/Http/Controllers/Mcp/OAuthSessionController.php:54`, `path: packages/api/app/Services/Meet/MeetRequestAuth.php:72`, `path: packages/api/app/Services/Auth/PasswordRecoveryService.php:116`
- **Done when:** one resolver turns username or email into a username (miss, disabled and ambiguous all behave like a wrong password) and replaces the lookup in `PasswordRecoveryService` (recovery keeps its deferred, unlimited lookup; see spec edge cases); it queries with `limit 2` so an ambiguous match is seen; DAV basic auth, token sign-in, MCP OAuth sign-in, Meet request auth and password recovery all use it, and on the four sign-in paths it runs before the rate limiter; the limiter keys on the resolved username, or on `id:<identifier>` plus IP when nothing resolves; app passwords and two-factor key on the resolved username; DAV principal is `principals/<username>`; the `username` request field accepts an email, max 254, and the OpenAPI description says so; the sign-in field says "Username or email"; tests cover each path, alternating identifiers, an unknown email, disabled users, ambiguous matches and recovery
- **Verify with:** `cd packages/api && composer done-gate`; apps: `pnpm --dir packages/apps exec vitest run` for the sign-in form; own browser e2e of web sign-in; DAV sign-in check with a real client
- **Parallel with:** none (needs chunk A)

## Test plan

- [ ] API: OpenAPI → failing feature test → implement → `composer done-gate` ([testing/test-first.md](../../skills/testing/test-first.md))
- [ ] UI: sign-in form label test (Vitest); story only if the field markup changes
- [ ] Security review of the resolver and limiter keys ([security](../../skills/security/SKILL.md))

## Doc updates (only if user wants)
- None.
