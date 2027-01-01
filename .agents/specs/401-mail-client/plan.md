# Mail client for your own IMAP and SMTP account

Derived from [spec.md](./spec.md). Chunk layout for parallel or sequential implementation.

## Goal

Ship Mail as a client for the user's existing provider: JMAP between app and server, an IMAP and SMTP adapter with a small index behind it, and a per-mailbox offline window on the device. See spec.md, Goal.

## Budget

Draws from the shared-hosting request budget (Epic #2284): the scheduler fetch and the doorbell are new traffic, so chunk G sets the pace and proves it with the traffic harness. Draws from device storage under the #2642 policy. Displaces nothing on main: Mail is a new app; the vendor `urn:wgw:jmap:mail` capability stays.

## Non-goals

See spec.md. In short: no mail server, no IDLE, no server-side mail copy, no attachments on the device, no S/MIME, PGP or Sieve.

## What exists

- Mail client removed; `/mail` redirects to `/` with 302. `path: packages/api/docs/mail/README.md:25`
- Stream-socket IMAP client with STARTTLS, EXAMINE (UIDVALIDITY), folder list, UID SEARCH, summaries and section fetch, read-only. `path: packages/api/app/Services/Calendars/Imip/ImapClient.php:12`, `:59`, `:87`, `:147`, `:172`, `:207`
- Fake IMAP server for tests. `path: packages/api/tests/Support/FakeImapServer.php:1`
- Team admin role check for Team-owned resources. `path: packages/api/app/Services/Teams/TeamRoles.php:46`, `:70`
- Encrypted per-user IMAP credentials for the Calendar reply mailbox. `path: packages/api/app/Services/Calendars/Imip/ImipMailboxSettings.php:14`, secret box `path: packages/api/app/Support/DataDirSecretBox.php:15`
- SMTP transport normalization for System email. `path: packages/api/app/Services/MailDelivery/MailDeliverySmtpTransport.php:10`
- Vendor capability `urn:wgw:jmap:mail` with `Mailbox/get` over the reply mailbox's folders. `path: packages/api/app/Services/Jmap/Capabilities/MailCapabilityProvider.php:10`, `path: packages/api/app/Services/Jmap/Methods/MailboxGetMethod.php:18`
- Client `JmapMailClient` with `Mailbox/get` only. `path: packages/apps/src/lib/jmap-client/mail/JmapMailClient.ts:21`
- Storage policy apps list without `mail`; budgets exist only for Drive and Docs. `path: packages/apps/src/lib/offline/core/storage-policy.ts:16`, `:46`
- Per-domain wipe and counts. `path: packages/apps/src/lib/offline/core/offline-wipe-domain.ts:27`, `:321`
- Domain table registration pattern. `path: packages/apps/src/lib/offline/calendars/calendars-schema.ts:79`
- Mail UI on branch `feat/mail-ui` (3 commits, Storybook only, mock data, 80 files), with its own spec, 1852 commits behind main on 2026-12-22.

  ```text
  $ git log origin/feat/mail-ui --oneline --not origin/main | tail -1
  7423dba0c feat(mail): mail ui in storybook with nested folders and a drive-style move dialog
  $ git rev-list --count origin/feat/mail-ui..origin/main
  1852
  ```
- Earlier JMAP-over-IMAP decision: build, with a sync cache and derived thread keys; based on `ext-imap`, which is gone. `path: packages/api/docs/mail/jmap-mail-decision.md:12`, `:26`
- Mail storage budget shape decided on 2026-12-17, in `gh issue view 2642`:

  > Per mailbox, on an own device, two time windows: previews (1 to 10 years, or all; default all) and full messages (1 month, 3 months, 1 year or all; default 3 months).

## Considered

Considered: our own REST mail API in the style of the older `/mail/*` routes — rejected because a JMAP pass-through for a future mail server or JMAP providers would then need a second client data layer, and JMAP's state and `/changes` model is what the offline mirror already uses.
Considered: restoring `ext-imap` and the removed `MailImapClient` from history — rejected because `ext-imap` has no CONDSTORE or MODSEQ API and left PHP core; the iMIP socket client already runs in production without it.
Considered: IMAP IDLE per account for instant mail — rejected because long-lived connections break the shared-hosting budget; the scheduler fetch plus doorbell is the suite pattern.
Considered: a server-side copy of messages (the 2026-08 `jmap_mail_messages` cache with more fields) — narrowed to an index without bodies, so the server holds no mail content.
Considered: PR #792 (closed, 2026-10-26) — not reopened; it is built on `ext-imap` and the removed REST layer. Its contract test batches are a reference for chunk E.

## Affected packages

- packages/api
- packages/apps
- docs

## Dependencies

1. Chunk A (spike) first. Its results decide MOVE, CONDSTORE and Sent-copy handling in E and F. The Greenhost run is enough to start E (see chunk A).
2. B (shared IMAP client) and D (CI IMAP server) in parallel after A. U (UI port to main, Storybook only) can run in parallel with everything from the start.
3. C (accounts) after B.
4. E (JMAP read) after B, C and D.
5. F (JMAP write) and G (fetch and doorbell) after E, in parallel.
6. H (offline store and budget) after E; its outbox part after F.
7. I (app wiring and Settings pane) after H and U, and after the product lead's UI review.
8. V last.

## Open decisions

- **Cron vs zero-config install (product lead decides).** Snooze, Send later and the mail fetch need the per-minute scheduler, which clashes with installing without any setup. Options: (1) Admin Health warns when the scheduler has not run for a few minutes and shows the cron line to copy; (2) a due run piggybacks on a response (after the response is sent) when the last run is over 60 seconds old, which works while anyone uses the app and does nothing when nobody visits; (3) the installer sets or checks the cron where the host allows it. Nothing is built for this until it is decided.

Decided 2026-12-22 with the product lead (Epic #401, Decisions): one personal mailbox per user and one Team mailbox per Team; no OAuth in this Epic (phase 2); compose with the shared rich-text editor. Later decisions are in spec.md, "Decisions since 2026-12-22".

## Invariants

- Inbound iMIP replies keep being polled and applied after the IMAP client moves. A wrong change stops invitation replies from updating events. Proof: `path: packages/api/tests/Feature/Calendars/ImipMailboxPollTest.php` assertion `test_new_reply_is_applied_and_the_cursor_moves`, and `path: packages/api/tests/Unit/Calendars/Imip/ImapClientTest.php` assertion `test_starttls_login_examine_and_search`.
- The vendor `urn:wgw:jmap:mail` `Mailbox/get` for the reply mailbox keeps answering. A wrong change breaks the folder picker in Calendar settings. Proof: `path: packages/api/tests/Feature/Calendars/CalendarReplyMailboxApiTest.php` assertion `test_mailbox_get_lists_the_stored_mailbox_as_jmap_mailboxes`.
- System email keeps sending. A wrong change to the shared SMTP code stops password resets and invites. Proof: `path: packages/api/tests/Feature/MailDelivery/MailDeliveryServiceTest.php` assertion `test_empty_from_uses_placeholder_and_can_submit`.
- No mail data reaches IndexedDB or localStorage outside the storage gate, and a shared device keeps nothing. A wrong change leaves personal mail on a shared computer. Proof: `path: packages/apps/src/lib/offline/core/offline-storage-gate.test.ts` assertions `opens y-indexeddb, raw IndexedDB and Dexie databases only in allowlisted modules` and `keeps nothing in IndexedDB or the wgw.offline. localStorage keys`.
- Every registered offline domain is wipeable per domain. A wrong change leaves the mail domain behind on sign-out. Proof: `path: packages/apps/src/lib/offline/core/offline-storage-gate.test.ts` assertion `lists each registered domain in the per-domain wipe`.
- After any chunk before I, main has no visible Mail app and `/mail` still redirects. A wrong change shows an unreviewed UI. Proof: `path: packages/apps/src/wegotworkspace/src/wegotworkspace-routes.mail.test.tsx`.

## Chunks

### Chunk A: provider spike

- **id:** `mail-spike-providers`
- **Skill:** testing
- **Inputs:** the socket client can log in, EXAMINE and fetch. `path: packages/api/app/Services/Calendars/Imip/ImapClient.php:39`
- **Done when:** a scratch script (not merged) probes Gmail, Outlook.com, Fastmail, iCloud and Dutch hosts before sign-in, and runs signed in against one Dutch shared host (decided with the product lead: Greenhost is enough for v1; Gmail and Fastmail signed-in runs are a later check and do not gate E; Outlook.com cannot sign in without OAuth, so it has no signed-in row). A `RESULTS.md` in this folder lists per provider: CAPABILITY (CONDSTORE, QRESYNC, MOVE, UIDPLUS, SPECIAL-USE, THREAD), whether UIDVALIDITY stays stable across a session and a day, what a move does to UIDs, whether SMTP submission puts a copy in Sent, which threading headers are present, which sign-in works (password, app password, OAuth only), and request counts and timings for a first fill of 1,000 messages. No passwords in the file.
- **Verify with:** `RESULTS.md` reviewed; each row names the command used.
- **Parallel with:** U

### Chunk B: shared IMAP client

- **id:** `mail-imap-client`
- **Skill:** api
- **Inputs:** client lives under Calendars. `path: packages/api/app/Services/Calendars/Imip/ImapClient.php:12`
- **Done when:** the client moves to `app/Services/Imap/` and iMIP uses it from there. It gains CAPABILITY, SELECT (with CONDSTORE), UID FETCH of flags and envelopes with `CHANGEDSINCE`, UID STORE, UID MOVE with a COPY plus EXPUNGE fallback, APPEND, CREATE, RENAME, DELETE, and SPECIAL-USE in LIST, plus NAMESPACE. Capabilities are read after login; a `LOGINDISABLED` listed after a login that worked is not a password refusal; CREATE goes under the personal namespace prefix (RESULTS.md, Greenhost). Parsers stay bounded by max bytes. Each new command has a unit test against `FakeImapServer`. iMIP invariants green.
- **Verify with:** `cd packages/api && php scripts/done-gate.php`
- **Parallel with:** D, U

### Chunk C: mail accounts

- **id:** `mail-accounts`
- **Skill:** api, security
- **Inputs:** reply-mailbox credential storage. `path: packages/api/app/Services/Calendars/Imip/ImipMailboxSettings.php:41`
- **Done when:** table `mail_accounts` with a unique owner (a user or a Team), display name, email, IMAP endpoint and login, SMTP endpoint and login, encrypted secrets, status. REST settings endpoints in OpenAPI: create, read (no secrets), update (omit password keeps it), delete (removes index rows), test connection (IMAP login and SMTP EHLO plus AUTH). Private-host and TLS rules as for iMIP. Rate limit on test. At most one account per user and one per Team, enforced by a unique key. Only a Team admin may write the Team account; members get it in their JMAP session and lose it when they leave the Team. Password or app password only.
- **Verify with:** `cd packages/api && php scripts/done-gate.php`
- **Parallel with:** none

### Chunk D: IMAP server in CI

- **id:** `mail-ci-imap`
- **Skill:** testing
- **Inputs:** `FakeImapServer` covers unit tests only. `path: packages/api/tests/Support/FakeImapServer.php:1`
- **Done when:** a Dovecot service in the dev compose `mail` profile and as a CI job service, seeded with deterministic mailboxes (a References thread, a moved message, flags, a large message). Tests that need it skip cleanly when it is absent. Setup documented in `packages/api/docs/mail/`.
- **Verify with:** CI job green with and without the service.
- **Parallel with:** B, U

### Chunk E: JMAP read

- **id:** `mail-jmap-read`
- **Skill:** api
- **Inputs:** vendor `Mailbox/get` must stay. `path: packages/api/app/Services/Jmap/Methods/MailboxGetMethod.php:18`
- **Done when:** index migrations; `urn:ietf:params:jmap:mail` with `Mailbox/get|changes`, `Email/query|get|changes`, `Thread/get`; `mb-` download resolver streaming from IMAP; `cannotCalculateChanges` on UIDVALIDITY change; old ids answer `notFound`; `Email/query` `text` uses the index plus the provider's `SEARCH TEXT`, and the spec says it can miss the newest mail on a provider whose search index trails delivery. Lifecycle contract test against the CI IMAP server: list, sync, flag elsewhere, move elsewhere, UIDVALIDITY bump. Mixed-domain batch test.
- **Verify with:** `cd packages/api && php scripts/done-gate.php`
- **Parallel with:** none

### Chunk F: JMAP write and sending

- **id:** `mail-jmap-write`
- **Skill:** api
- **Inputs:** SMTP transport normalization. `path: packages/api/app/Services/MailDelivery/MailDeliverySmtpTransport.php:16`
- **Done when:** `Email/set` (keywords, mailboxIds move, destroy, draft create from uploaded blob), `Mailbox/set`, `Identity/get` (list), `EmailSubmission/set` with `urn:ietf:params:jmap:submission`; Sent copy learned per account (spec.md, Sending); write-then-sync takes the incremental `/changes` path. Contract tests against the CI IMAP server and Mailhog.
- **Verify with:** `cd packages/api && php scripts/done-gate.php`
- **Parallel with:** G

### Chunk G: background fetch and doorbell

- **id:** `mail-fetch-doorbell`
- **Skill:** api, live-source
- **Inputs:** the iMIP poller is the pattern for a scheduled per-mailbox fetch. `path: packages/api/app/Services/Calendars/Imip/ImipMailboxPoller.php:1`
- **Done when:** a scheduler command fetches accounts with a per-account interval and an instance concurrency cap, updates the index, and rings a `mail` live source on change. Accounts in "needs attention" are skipped. The traffic harness shows the idle and active request rates per user stay inside the Epic #2284 budget.
- **Verify with:** `cd packages/api && php scripts/done-gate.php`; `pnpm live:new` conformance; traffic harness report.
- **Parallel with:** F

### Chunk H: offline store and Mail budget

- **id:** `mail-offline`
- **Skill:** workspace
- **Inputs:** `STORAGE_APPS` without mail. `path: packages/apps/src/lib/offline/core/storage-policy.ts:16`; per-domain wipe `path: packages/apps/src/lib/offline/core/offline-wipe-domain.ts:321`
- **Done when:** `JmapMailClient` covers the subset; a `mail` Dexie domain registered through `registerOfflineDomainTables`; `mail` in `STORAGE_APPS` with a per-mailbox budget (two windows, defaults as in spec.md), per-mailbox wipe with counts; outbox rows for keywords, moves, destroy and send; inbound sync driven by the doorbell. Gate and wipe invariants green.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/offline src/lib/jmap-client/mail`
- **Parallel with:** F (store part), after F (outbox part)

### Chunk L: snooze and send later on the server

- **id:** `mail-later`
- **Skill:** api, workspace
- **Inputs:** snooze lived in tab memory and send later stayed in Drafts. `path: packages/apps/src/lib/api/wgw/mail-jmap-source.ts`
- **Done when:** `snoozedUntil` and `sendAt` are Email properties stored in our own tables (`mail_snoozes`, `mail_scheduled_sends`); `wgw:mail:due` runs every minute next to `wgw:mail:fetch`, wakes snoozed threads (unread, doorbell) and sends due drafts exactly once (claim, submit, file); a crash during SMTP never resends; a failing account stays due with backoff and gives up after `MailDueWork::MAX_ATTEMPTS`; editing a scheduled draft replaces it and keeps its time; both go through the outbox offline.
- **Verify with:** `cd packages/api && WGW_TEST_IMAP_REQUIRED=1 php vendor/bin/phpunit tests/Feature/Mail/MailSnoozeAndSendLaterContractTest.php`; live e2e `packages/apps/e2e/mail-live.spec.ts` with the scheduler running.
- **Parallel with:** none (after H)

### Chunk U: Mail UI to main (Storybook only)

- **id:** `mail-ui-port`
- **Skill:** apps-ui, storybook
- **Inputs:** UI on `feat/mail-ui`, 1852 commits behind main. `cmd: git rev-list --count origin/feat/mail-ui..origin/main` → `1852`
- **Done when:** `mail-core`, its mock operations and stories land on main without a route or app-rail entry. Components follow current suite norms (selection blue, `FieldLabelRow`, list keymap). Stories under `Features/Mail/…`. Route invariant green.
- **Verify with:** `pnpm test:apps-done-gate`
- **Parallel with:** A, B, C, D, E

### Chunk I: app wiring and Settings

- **id:** `mail-app-wiring`
- **Skill:** workspace, apps-ui
- **Inputs:** the `/mail` redirect to remove. `path: packages/api/docs/mail/README.md:25`
- **Done when:** the live `operations` source on the offline layer; compose on the shared rich-text editor with an HTML and plain-text body; sidebar with the personal mailbox and the user's Team mailboxes; route and app rail; `mailClient` and `availability.mail` true when an account exists; Settings Mail pane with personal account setup, connection test and the two storage windows with an estimated size; Team mailbox setup for Team admins; tested by Playwright in the real app with screenshots. Waits for the product lead's UI review before merge.
- **Verify with:** `pnpm test:apps-done-gate`; Playwright run in the real app.
- **Parallel with:** none

### Chunk V: cross-chunk verify

- **id:** `mail-verify`
- **Skill:** testing
- **Inputs:** all chunks merged.
- **Done when:** verifier `PASS` or `PASS_WITH_NITS` from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md), Epic #401 Done when checked with [verify-issue](../../skills/verify-issue/SKILL.md), and an end-to-end run with a real provider account.
- **Verify with:** [done-checklist](../../skills/developer/done-checklist.md)
- **Parallel with:** none

## Test plan

- [ ] Spike results for the Greenhost run before E starts; other providers later.
- [ ] API: OpenAPI first, failing feature test, then code, then the done gate, for B, C, E, F and G.
- [ ] Lifecycle contract tests against the CI IMAP server (E, F).
- [ ] UI: mock-tier stories (U), Vitest for the offline store and budget (H), Playwright in the real app (I).
- [ ] Traffic harness for G.
- [ ] Shared-device sign-out with mail in the outbox (H, I).

## Doc updates (only if user wants)

- `packages/api/docs/mail/README.md` and the status line of `jmap-mail-decision.md` when E lands.
