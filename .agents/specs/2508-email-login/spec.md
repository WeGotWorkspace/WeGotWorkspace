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
- Stored email is normalized (trimmed, lowercase) on every write. Comparison is on the normalized value.
- A single resolver (username or email → username) is used by all password paths. A miss, a disabled user and an ambiguous match all fail like a wrong password: same error, no timing difference worth exploiting, no hint that an email exists.
- Rate limiting and app-password verification key on the resolved username, never on the typed identifier, so alternating username and email cannot reset or dodge a limit.
- DAV `check()` returns `principals/<username>` for the resolved user, not the typed email.
- No new cache on disk, DB or Redis for the lookup; it is one indexed query.
- Local-only: a future federated identity is keyed by (workspace, subject) in its own namespace and must not occupy a local email slot.

## Edge cases

- An email equal to another user's username cannot happen: usernames only allow `[a-z0-9_-]`, so they never contain `@`. A typed identifier containing `@` is looked up as email, otherwise as username.
- The installer fills `username@localhost` when no email is given. That is unique per username and stays valid.
- Existing duplicate emails (case variants included) block the unique-index migration. The migration stops with a list of the offending principals and changes nothing. It never merges or clears emails on its own.
- Clearing an email (empty) stays allowed and does not count as a duplicate.
- Changing an email to one that is in use fails with a clear, translatable message on the admin edit and the self-service profile; create fails the same way.
- Calendar iMIP delivery already matches `lower(email)` (`app/Services/Calendars/CalendarPrincipalAddresses.php:62`); uniqueness makes that match single-valued.
