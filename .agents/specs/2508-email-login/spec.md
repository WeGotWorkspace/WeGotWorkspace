Source: #2508 (body-hash: 39477eb7)
Goal: WeGotWorkspace/Product#166

# Sign in with email address or username

## Goal

Every password sign-in path accepts either the account username or the account's email address. The identifier is resolved to the username once, at the edge of each path; everything after that (rate limits, app passwords, two-factor, tokens, DAV principals) keeps working on the username. To make that safe, an email address becomes unique among local accounts.

## Non-goals

- Cross-workspace or federated sign-in. Email is never the identity and never links accounts across workspaces.
- Passwordless email links or codes.
- Changing how usernames are created or what they look like.
- Any visible UI change beyond the sign-in field label and the duplicate-email message.

## Affected packages

- packages/api
- packages/apps (sign-in field label and the duplicate-email message only)

## Technical constraints

- The username stays the identity: `users.username`, `principals.uri = principals/<username>`, token subjects and sessions are unchanged.
- Email lives on `principals.email` (nullable). Group principals have no email. Uniqueness applies to user principals with a non-empty email.
- Stored email is normalized (trimmed, lowercase) on every write. Empty becomes `NULL`, never `''`. Comparison is on the normalized value.
- A single resolver (username or email → username) is used by every path that takes a typed identifier: DAV basic auth, token sign-in, MCP OAuth sign-in, Meet request auth and password recovery. It replaces the existing private lookup in `PasswordRecoveryService::resolveUser`, which today takes the first match. An identifier containing `@` is looked up as email, anything else as username. Zero or several matches return null.
- A miss, a disabled user and an ambiguous match all fail like a wrong password: same error and no hint that an email exists. Timing is no worse than username sign-in today (an unknown name returns without hashing); this spec does not add a dummy hash.
- The resolver runs before the rate limiter on all four sign-in paths, because the limiter is keyed per user. A resolved identifier is limited under its username, so alternating username and email shares one limit. An identifier that resolves to nobody is limited under its normalized form (`id:<identifier>`) plus the IP keys, so a miss still counts.
- App-password verification and two-factor key on the resolved username.
- Anyone who knows an identifier can burn the per-user limit (30 tries in 15 minutes from any address) and lock that person out of password sign-in from addresses they have not used before. Email addresses are more public than usernames, so this grows. Accepted: the existing known-address exemption keeps the owner's usual addresses working.
- DAV `check()` returns `principals/<username>` for the resolved user, not the typed email.
- No new cache on disk, DB or Redis for the lookup; it is one indexed query.
- The request field stays `username` and now accepts an email; its maximum length goes from 190 to 254. The OpenAPI description says so.
- Local-only: a future federated identity is keyed by (workspace, subject) in its own namespace and must not occupy a local email slot.

## Edge cases

- An email equal to another user's username cannot happen: usernames only allow `[a-z0-9_-]`, so they never contain `@`. A typed identifier containing `@` is looked up as email, otherwise as username.
- The installer fills `username@localhost` when no email is given. That is unique per username and stays valid.
- Existing duplicate emails (compared on `lower(trim(email))`) must never halt an upgrade. The migration first checks for duplicates and writes nothing if it finds any: it leaves the index off, logs the offending principals and the app shows an admin warning listing them. While the index is off, an email identifier that matches more than one principal is ambiguous and fails closed, so sign-in by email works only for unique addresses. A console command re-checks and adds the index once the admin has fixed the duplicates. With no duplicates, the migration normalizes (`lower(trim)`, `''` to `NULL`) and adds the unique index in one transaction. It never merges or clears emails on its own.
- The unique index covers every row of `principals`, group and container principals included. They all have `NULL`, which does not collide.
- Clearing an email (empty) stays allowed and does not count as a duplicate.
- Changing an email to one that is in use fails with HTTP 400 `bad_request` and a clear message on admin create, admin update and the self-service profile, as other validation errors do today. Installer create goes through `InstallerSeeder::seed`, which does not change the email it is given.
- The installer default `<username>@localhost` is skipped (email left `NULL`) when that address is already taken, so a user cannot block a future account by claiming its default address.
- Changing an email strands clients that sign in with the old one, for example a DAV client set up with the email. Failed tries for a reused old address count against the new owner's limit. Accepted; the email field shows a short hint that sign-in by email follows the new address, and clients are better set up with the username or an app password.
- Calendar iMIP delivery already matches `lower(email)` (`app/Services/Calendars/CalendarPrincipalAddresses.php:62`); uniqueness makes that match single-valued.
