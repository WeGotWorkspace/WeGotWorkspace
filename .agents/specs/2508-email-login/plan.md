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
- The web, JMAP and Meet paths validate through one class that builds a PDO basic-auth check on the typed name. `path: packages/api/app/Services/Auth/SabreCredentialValidator.php:18`
- Token sign-in passes the typed `username` into the auth token service. `path: packages/api/app/Http/Controllers/Api/V1/Auth/TokenController.php:24`
- MCP OAuth sign-in looks the user up by typed `username`. `path: packages/api/app/Http/Controllers/Mcp/OAuthSessionController.php:58`
- Rate limits are keyed by username. `path: packages/api/app/Services/Auth/LoginRateLimiter.php:37`, `path: packages/api/app/Services/Auth/LoginRateLimiter.php:66`
- `principals.email` is nullable and has no unique index; only `uri` is unique. `path: packages/api/database/migrations/wgw/2026_06_06_000010_wgw_create_core_identity_tables.php:26`
- Nothing checks email uniqueness on create or change: admin create trims only, admin update and self-service profile write the value as given. `path: packages/api/app/Services/Admin/AdminUserProvisionerService.php:123`, `path: packages/api/app/Services/Settings/UserProfileService.php:20`
- Usernames are already restricted to lowercase letters, digits, `_` and `-`, so they never contain `@`. `path: packages/api/app/Services/Admin/AdminUserProvisionerService.php:230`
- The installer defaults an empty email to `<username>@localhost`. `path: packages/api/app/Services/Installer/InstallerSeeder.php:31`
- Calendar delivery already matches principals by `lower(email)`. `path: packages/api/app/Services/Calendars/CalendarPrincipalAddresses.php:62`

## Considered
Considered: adding an `email` column on `users` and a second login table — rejected, `principals.email` already holds the address and a second copy would drift. Considered: accepting the first match on duplicates — rejected, it signs the wrong person in. Considered: making email the primary identifier — rejected, federation and renames need a stable username. Chosen: resolve email → username at each edge, keep username as identity.

## Affected packages
- packages/api
- packages/apps (sign-in label, duplicate-email message)

## Dependencies
1. Chunk A (unique email) before chunk B (sign in with email). B relies on a single-valued email lookup.

## Open decisions
None — every choice is made. Existing duplicates are not auto-fixed: the migration stops and lists them for an admin to resolve by hand.

## Invariants
- Signing in with a username keeps working on every path. A wrong change breaks DAV, web, JMAP, Meet and MCP sign-in for everyone. Proof: `path: packages/api/tests/Feature/Auth/LoginBehaviorTest.php`
- Rate limiting still stops repeated wrong tries when the typed identifier alternates between username and email. A wrong change lets an attacker double their tries. Proof: `path: packages/api/tests/Feature/Auth/EmailLoginRateLimitTest.php` assertion `alternating_identifiers_share_one_limit`
- A duplicate or ambiguous email never signs anyone in. A wrong change signs in the wrong account. Proof: `path: packages/api/tests/Feature/Auth/EmailLoginTest.php` assertion `ambiguous_email_is_rejected`
- After chunk A, main still works without chunk B: sign-in by username only, email just unique. Proof: `cmd: cd packages/api && php artisan test tests/Feature/Auth tests/Feature/Admin tests/Feature/Settings`
- DAV clients that sign in with an email still get the `principals/<username>` principal. A wrong change gives them an unknown principal URL. Proof: `path: packages/api/tests/Feature/Dav/EmailLoginDavTest.php` assertion `principal_is_username`

## Chunks

### Chunk A: Unique email
- **Skill:** api, security
- **Inputs:** email has no uniqueness today — `path: packages/api/app/Services/Admin/AdminUserProvisionerService.php:123`; no unique index — `path: packages/api/database/migrations/wgw/2026_06_06_000010_wgw_create_core_identity_tables.php:26`
- **Done when:** one normalizer (trim, lowercase) is used by admin create, admin update, self-service profile and the installer; each rejects an address in use with a clear message; a migration lowercases existing emails, stops with a list of principals if duplicates remain, otherwise adds a unique index; empty email still allowed; OpenAPI describes the new 409/422 response; feature tests cover create, update, profile, case variants, empty email and the migration's duplicate stop
- **Verify with:** `cd packages/api && composer done-gate` (or CI shards) and `gh issue view 2508` AC via verify-issue
- **Parallel with:** none

### Chunk B: Sign in with email
- **Skill:** api, security, apps-ui
- **Inputs:** every path takes a typed username — `path: packages/api/app/Dav/Auth/SabrePdoBasicAndCookieAuth.php:66`, `path: packages/api/app/Services/Auth/SabreCredentialValidator.php:18`, `path: packages/api/app/Http/Controllers/Api/V1/Auth/TokenController.php:24`, `path: packages/api/app/Http/Controllers/Mcp/OAuthSessionController.php:58`
- **Done when:** one resolver turns username or email into a username (miss, disabled and ambiguous all behave like a wrong password); DAV basic auth, token sign-in, MCP OAuth sign-in, Meet, JMAP and the current-password check all use it; rate limiter, app passwords and two-factor key on the resolved username; DAV principal is `principals/<username>`; the sign-in field says "Username or email"; tests cover each path, alternating identifiers, disabled users and a missing match
- **Verify with:** `cd packages/api && composer done-gate`; apps: `pnpm --dir packages/apps exec vitest run` for the sign-in form; own browser e2e of web sign-in; DAV sign-in check with a real client
- **Parallel with:** none (needs chunk A)

## Test plan

- [ ] API: OpenAPI → failing feature test → implement → `composer done-gate` ([testing/test-first.md](../../skills/testing/test-first.md))
- [ ] UI: sign-in form label test (Vitest); story only if the field markup changes
- [ ] Security review of the resolver and limiter keys ([security](../../skills/security/SKILL.md))

## Doc updates (only if user wants)
- None.
