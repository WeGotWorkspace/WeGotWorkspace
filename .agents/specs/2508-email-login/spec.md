Source: #2508 (body-hash: 73a19690)
Goal: WeGotWorkspace/Product#166

# Sign in with email address or username

## Goal

Every password sign-in path accepts either the account username or the account's email address. The identifier is resolved to the username once, at the edge of each path; everything after that (rate limits, app passwords, two-factor, tokens, DAV principals) keeps working on the username. To make that safe, an email address becomes unique among local accounts.

## Non-goals

- Cross-workspace or federated sign-in. Email is never the identity and never links accounts across workspaces.
- Passwordless email links or codes.
- Changing how usernames are created or what they look like.
- Any visible UI change beyond three small pieces: the sign-in field label, the duplicate-email message, and a hint at the email field.

## Affected packages

- packages/api
- packages/apps (sign-in field label, duplicate-email message, email field hint)

## Technical constraints

- The username stays the identity: `users.username`, `principals.uri = principals/<username>`, token subjects and sessions are unchanged.
- Email lives on `principals.email` (nullable). Group principals have no email. Uniqueness applies to user principals with a non-empty email.
- The resolver looks up `email = <normalized identifier>` with `limit 2`, so an ambiguous match is seen and returns null. Never `->first()`.
- Stored email is normalized (trimmed, lowercase) on every write. Empty becomes `NULL`, never `''`. Comparison is on the normalized value.
- A single resolver (username or email → username) is used by every path that takes a typed identifier: DAV basic auth, token sign-in, MCP OAuth sign-in, Meet request auth and password recovery. It replaces the existing private lookup in `PasswordRecoveryService::resolveUser`, which today takes the first match. An identifier containing `@` is looked up as email, anything else as username. Zero or several matches return null.
- A miss, a disabled user and an ambiguous match all fail like a wrong password: same error and no hint that an email exists. Timing is no worse than username sign-in today (an unknown name returns without hashing); this spec does not add a dummy hash.
- The resolver runs before the rate limiter on all four sign-in paths, because the limiter is keyed per user. A resolved identifier is limited under its username, so alternating username and email shares one limit. An identifier that resolves to nobody is limited under its normalized form (`id:<identifier>`) plus the IP keys, so a miss still counts.
- App-password verification and two-factor key on the resolved username.
- Anyone who knows an identifier can burn the per-user limit (30 tries in 15 minutes from any address) and lock that person out of password sign-in from addresses they have not used before. Email addresses are more public than usernames, so this grows. Accepted: the existing known-address exemption keeps the owner's usual addresses working.
- DAV `check()` returns `principals/<username>` for the resolved user, not the typed email.
- No new cache on disk, DB or Redis for the lookup; it is one query on the normalized email, indexed once the unique index exists.
- The request field stays `username` and now accepts an email; its maximum length goes from 190 to 254. The OpenAPI description says so.
- Local-only: a future federated identity is keyed by (workspace, subject) in its own namespace and must not occupy a local email slot.

## Edge cases

- An email equal to another user's username cannot happen: usernames only allow `[a-z0-9_-]`, so they never contain `@`. A typed identifier containing `@` is looked up as email, otherwise as username.
- Existing duplicate emails never halt an upgrade and are resolved by role (decided by the product lead, 2026-12-01; no duplicates are known to exist today). The migration reads tables only, never models: `principals.email`, `users.is_admin` and `team_admins.username`, joined through `principals.uri = principals/<username>`. It first normalizes every row (`lower(trim)`, `''` to `NULL`). For each set of principals sharing an email, the highest role keeps it: org admin (`users.is_admin`) over team admin (a `team_admins` row) over member. Every other principal in the set gets `NULL`. Equal roles are broken by the lowest `users.id`. Then the migration adds the unique index `uniq_principals_email`.
- A cleared email is a silent change for that person: password recovery by email stops working, calendar invitations stop reaching them, and signing in with the old address fails like a wrong password. They can still sign in by username and an org admin can reset their password. Accepted by the product lead's rule for a case that is not known to exist: each cleared address is logged with the username, and `wgw:email:enforce-unique` prints every address it clears. No admin UI, no audit-log entry.
- Existing calendar events that name a cleared address as organizer or attendee match the winner afterwards (`CalendarPrincipalAddresses.php:62` matches by `lower(email)`), and iTIP replies reach the winner's inbox. Before, `->first()` picked either one arbitrarily, so this is not worse, but it is now fixed behavior.
- If creating the index fails (a concurrent write can slip a duplicate in, and MySQL ends a transaction at `ALTER TABLE`), the migration does not throw: it logs and leaves the index off. The resolution and index creation are retried inside `WgwSchemaMigrator::migrate()`, so every upgrade path gets it: the artisan command, the ZIP updater and the installer all call that method. `wgw:email:enforce-unique` (in `routes/console.php`) runs the same step by hand. Until then the application still refuses new duplicates, without a database guarantee, and an ambiguous email match fails closed.
- Because every stored email is normalized, the resolver query is correct with or without the index; without it, it is a scan.
- The unique index covers every row of `principals`, group and container principals included. They all have `NULL`, which does not collide.
- Clearing an email (empty) stays allowed and does not count as a duplicate.
- Changing an email to one that is in use fails with HTTP 400 `bad_request` and a clear message on admin create, admin update and the self-service profile, as other validation errors do today. Admin create goes through `InstallerSeeder::seed`, which replaces an empty email with `<username>@localhost`; that default is unique per username and stays valid, except that it is skipped (email left `NULL`) when the address is already taken, so a user cannot block a future account by claiming its default address.
- Changing an email strands clients that sign in with the old one, for example a DAV client set up with the email. Failed tries for a reused old address count against the new owner's limit. Accepted; the email field shows a short hint that sign-in by email follows the new address, and clients are better set up with the username or an app password.
- Password recovery is not limited before the lookup, on purpose: its response is deferred to avoid a timing difference. Alternating username and email therefore doubles the reset requests one person can make. Accepted; do not "fix" it by moving the lookup before a limiter.
- Calendar iMIP delivery already matches `lower(email)` (`app/Services/Calendars/CalendarPrincipalAddresses.php:62`); uniqueness makes that match single-valued.
