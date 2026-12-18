Source: #2930 (body-hash: f38d55ab)
Goal: WeGotWorkspace/Product#179

# Move a whole Google Workspace organization from the admin settings

Technical translation of Epic [#2930](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/2930). The design rests on a spike (2026-12-17/18) that moved a seeded trial Workspace — 4 people, ~170 MB Drive, one shared drive with four roles — into a local instance in 3.5 minutes. Numbers below come from that run.

## Goal

An admin connects a Google Workspace organization once. The server then reads it with a service account and domain-wide delegation (no person's password) and writes each person's data through the per-user import services that exist today:

- calendars, tasks and Keep notes;
- contacts;
- owned Drive files;
- shared drives, which become Teams.

The admin maps Google people to accounts, watches progress per person, reads a loss report, and runs a second pass on switch-over day that only brings what changed. Imports never send invitations.

## Non-goals

- **Mail.** That comes with the Mail app (Product#18). The read side is proven (Gmail API raw + IMAP XOAUTH2 under the same delegation), and the job model leaves a slot for a mail mover.
- **One person importing their own Google account** (Product#101, #103, #111). Movers D and E are written so a later per-person OAuth flow can reuse them.
- **Ongoing or two-way sync** with Google.
- **Microsoft 365 and other sources.**
- **Drive comments, revision history and Forms.** Google Forms cannot be exported.
- **Passwords.** Google does not expose them.

## Affected packages

- `packages/api` — Google client (JWT, token cache, paging, retry), movers, job model, admin endpoints, OpenAPI.
- `packages/apps` — admin settings UI (chunk I).
- `docs` — admin guide: the delegation entry for the hosted service; the key steps for self-host.

## Technical constraints

**Access**
- Admin-only. The endpoints sit under the existing `wgw.role:admin` + `wgw.not-external` admin group.

**Credentials**
- *Hosted service:* one service account per environment. Its private key never sits in the app process: JWTs are signed by a KMS or HSM, and only the client ID is shown to customers.
- *Self-host:* an uploaded JSON key is stored encrypted at rest. The `private_key` is never logged, echoed or returned by any endpoint.
- *Tokens:* access tokens are cached per (person, scope set) until expiry, never written to the database, and their values are never logged.

**Scopes**
- Request exactly the scopes the admin listed. A token request with any scope missing from the delegation entry fails with `unauthorized_client`.
- The hosted list is read-only: `admin.directory.user.readonly`, `admin.directory.group.readonly`, `calendar.readonly`, `carddav`, `contacts.readonly`, `directory.readonly`, `tasks.readonly`, `drive.readonly`, `keep.readonly`. Whether Google's CalDAV accepts `calendar.readonly` is still to verify (plan, chunk B).

**Never send invitations**
- Movers write through `CalendarEventRepository::importFromIcs`, `TaskImportService::importFromIcs` and `ContactCardRepository::importVcards`, never through Sabre DAV. A DAV PUT of an event with attendees runs the scheduling and iMIP plugins: 48 invitation mails in the spike.

**Memory and size**
- Drive downloads stream to a temp file and then into storage. A 40 MB file must not be held in a PHP string.
- Google caps each native-file export at 10 MB.

**Google quotas**
- Back off on 429, 5xx and `rateLimitExceeded`/`userRateLimitExceeded` 403, honouring `Retry-After`. The spike client retried up to 6 times with exponential backoff.
- Drive quota is per project and per person. The run is parallel across people, not within one person.

**Shared hosting**
- The 60 requests/min/IP inbound ban limits how often a browser may poll progress. It does not limit outbound calls to Google.
- No worker: the admin's open tab drives the steps. Drive is excluded by default; the dry run shows its total size, and only a Drive under the threshold may move this way (plan, decision H).

**Idempotency**
- Fixed UIDs (Google `iCalUID`, vCard `UID`, `google-task-<id>`, `google-keep-<id>`) and fixed Drive paths, so a re-run overwrites instead of duplicating.

## Edge cases

**Calendar**
- An attendee copy of an event appears in every invitee's calendar with the same UID. Each person gets their own copy; this matches how Google stores it.
- Cancelled recurrence instances come as separate API items with no `iCalUID`; they are EXDATEs in the ICS and not missing.
- A calendar shared *to* a person (`accessRole` writer or reader) is skipped. Its owner's copy moves.
- `colorId` and `eventType` (out-of-office, focus time, working location) are not in the ICS. They go into the report.

**Contacts**
- Google writes a yearless birthday as `BDAY;VALUE=DATE,X-APPLE-OMIT-YEAR=1604`. This is repaired before parsing (chunk A).
- Google CardDAV returns 400 on `addressbook-query`. Use PROPFIND plus `addressbook-multiget` in batches of 100.

**Keep**
- Keep refuses a checked list item with unchecked children on write. On read, a checklist becomes Markdown `- [ ]` / `- [x]`.

**Drive names and items**
- Names with `/` become `∕` (U+2215).
- Duplicate names in one folder get ` (2)`, ` (3)`, also for folders.
- Shortcuts are skipped and reported.
- Trashed items are not moved.

**Drive native files**
- An export over the 10 MB cap fails per file; the run goes on.
- Forms cannot be exported and are reported.

**Shared drives and Teams**
- Commenter and reader roles widen to Team member. The report lists each widened person.
- A person's Directory alias that collides with another account's email is reported, not merged.

**People**
- A Google person whose username is already taken: when the email matches, link to that account; otherwise ask the admin for a username. This happened in the spike: a test account already existed.
- Suspended Google people are listed but not selected by default.
- Google super admins show "Admin in Google" with the admin box pre-ticked. Admin is granted only after the admin confirms (plan, decision C).
