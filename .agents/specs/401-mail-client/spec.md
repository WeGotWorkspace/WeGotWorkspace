Source: #401 (body-hash: 2ec95454)
Goal: WeGotWorkspace/Product#18

# Mail client for your own IMAP and SMTP account

Technical translation of Epic #401 after its restart on 2026-12-22. It replaces the M1/M2 plan in `packages/api/docs/mail/jmap-mail-decision.md` where they differ. The earlier spec stays in `.agents/specs/archive/2026/452-jmap-envelope-mail/`.

## Goal

A Mail app (`mail-core`) that reads and sends mail through the user's existing provider. The app speaks a fixed RFC 8621 subset to our `/jmap` endpoint. The server adapts that subset to IMAP and SMTP, keeps a small per-account index so `/changes` and `threadId` are honest, and streams bodies and attachments from the provider. The client mirrors a per-mailbox window into IndexedDB through the device storage policy (#2642), queues writes in the outbox, and learns about new mail from the doorbell.

## Non-goals

- A mail server of our own on any install route. Hosting mail is a later decision.
- IMAP IDLE, NOTIFY or any connection that outlives one request or one scheduler run.
- Storing a copy of messages on the server. Only the index below is stored. One exception: the remote-image proxy keeps a shared disk cache of images it fetched (see Decisions, Remote images). That cache holds no message bodies or attachments.
- Storing attachments on the device, also for drafts saved offline.
- S/MIME, PGP, Sieve, `VacationResponse`, MDN, `SearchSnippet`.
- Supporting third-party JMAP clients against the IMAP adapter.
- OAuth sign-in. Phase 2; until then Microsoft 365 accounts cannot connect.
- More than one mailbox per user or per Team.
- Changing inbound iMIP (`calendar_reply_mailboxes`) or System email (`mail_delivery_*`). A Mail account does not replace the Calendar reply mailbox in this Epic.

## Affected packages

- packages/api: shared IMAP client, mail accounts, JMAP mail methods, mail blob resolver, scheduler fetch, doorbell source, OpenAPI.
- packages/apps: `lib/jmap-client/mail`, `lib/offline/mail`, storage policy, `mail-core` (from `feat/mail-ui`), Settings Mail pane, route and app rail.
- docs: `packages/api/docs/mail/`, the decision doc status line.

## Technical constraints

- **JMAP surface.** Capability `urn:ietf:params:jmap:mail` plus `urn:ietf:params:jmap:submission`. Methods: `Mailbox/get|changes|set`, `Email/query|get|changes|set`, `Thread/get`, `Identity/get`, `EmailSubmission/set`, `/jmap/upload` for drafts and attachments, `/jmap/download` with an `mb-` resolver that streams from IMAP. The existing vendor capability `urn:wgw:jmap:mail` (the Calendar reply mailbox's folder list) stays as it is.
- **Accounts.** Each user has at most one personal mailbox, and each Team at most one Team mailbox (decided 2026-12-22). Each mailbox is one JMAP account; the account id never contains a host or a login. A user's session lists their personal account plus the Team accounts of the Teams they belong to.
- **Team mailbox access.** A Team admin (`TeamRoles::isTeamAdmin`) connects, edits and removes the Team mailbox. Every Team member reads it and sends from its identity. Losing membership removes the account from the session at once.
- **Sign-in.** Password or app password over TLS. No OAuth in this Epic.
- **Connect with little typing (decided 2026-12-24).** The Connect dialog has three steps. Step 1 asks only name, address and password; `POST …/mail/account/discover` finds the servers in the order of `MailCandidateSources`: the bundled provider list by domain, the domain's own autoconfig document over https, RFC 6186 SRV records, the bundled list by MX host, the usual host names on the domain the MX hosts belong to, then the usual host names on the address domain. It connects when both logins work. It never asks a third party such as Thunderbird's ISPDB. A refused password keeps step 1; a provider that wants an app password says so with its help link. Step 2 asks only the two host names and tries the usual ports and TLS modes. Step 3 is the full form. Every probe passes the private-host check and connects to the checked address; one attempt stays under 20 seconds and 12 logins, eight attempts per user per ten minutes.
- **Snooze and send later (WGW properties).** IMAP has no place for either, so both live in our own tables next to the index and are Email properties outside RFC 8621. `snoozedUntil` (UTCDate or null) is kept per thread: it reads the same on every Email of the thread, and setting it on one Email snoozes or unsnoozes the whole thread, for every device and every member of a Team mailbox. Clients hide a thread while the time lies ahead; a past value stays, so the thread lists as new from that moment. `sendAt` (UTCDate or null) is only accepted on a draft in Drafts, also in the create. The server sends that draft at that time with no browser open, and clearing it or deleting the draft cancels it. The per-minute task `wgw:mail:due` (next to `wgw:mail:fetch`) does what needs a clock. It marks a woken thread's newest received message unread and rings the doorbell. It sends due drafts exactly once: it claims the row, sends, marks it submitted, then files the draft in Sent. A run that died during SMTP never sends again (the draft stays). A wrong password marks the account as needing attention and the send stays due.
- **IMAP session rules (from the provider spike, RESULTS.md).** Capabilities are read after login, never from the greeting: Cyrus shows almost nothing before login. A `LOGINDISABLED` listed after a login that worked is not a refusal of passwords; only a failed `LOGIN` marks the account "needs attention". New folders are created under the personal namespace prefix from `NAMESPACE` (Cyrus refuses a top-level `CREATE`), and display names strip that prefix.
- **Ids.** Email ids are opaque server ids mapped to `(account, mailbox, uidvalidity, uid)` in the index. A move with the `MOVE` extension and `UIDPLUS` keeps the Email id. Without those it is destroyed and created, which RFC 8621 allows. A UIDVALIDITY change answers `cannotCalculateChanges` for that account and never serves the wrong message for an old id.
- **State.** Per account and mailbox: UIDVALIDITY, UIDNEXT, HIGHESTMODSEQ when the provider has CONDSTORE. With CONDSTORE, flag changes come from `CHANGEDSINCE`. Without it, flags are compared in a recent window per mailbox, and older flag changes appear on refetch. QRESYNC is used when present and never required.
- **Threads.** `thread_key` from the normalized root of References and In-Reply-To. Fallback: normalized subject plus participants inside a time window. Threads span mailboxes of one account.
- **Index tables.** Account, mailbox state, message rows (ids, uid, flags, thread key, internal date, size, preview fields needed for `Email/query` sort and filter). No bodies, no attachment bytes. Rows are deleted when the account is removed.
- **Credentials.** Encrypted with `DataDirSecretBox` under their own key label, never returned by the API. TLS required (`ssl` or `starttls`). Private hosts refused unless the existing iMIP override allows them.
- **Folder roles.** Inbox, Sent, Drafts, Trash, Junk and Archive come from SPECIAL-USE flags (RFC 6154), else from the folder name (English and Dutch, top level or directly under INBOX). A person can choose another folder for any role but Inbox with `Mailbox/set` `role` (on update, or on create for a new folder). `role: null` gives the folder back to the detected role. The choice is kept per account by IMAP folder name, survives a resync and a rename of a parent, and applies for every device and Team member. A new Sent folder resets the "does the provider file its own copy" probe.
- **Attachments to Drive.** `MailAttachment/copyToDrive` (WGW, under `urn:ietf:params:jmap:mail`) copies an attachment's `mb-` blob from IMAP into the caller's Drive on the server: stored as the user's blob, then created through FileNode/set with `onExists: rename`, so Drive's free-space limit, "(1)" names and versions hold. A personal mailbox saves only into the user's own tree, a Team mailbox only into that Team's tree. Without `parentId` it goes to the folder chosen for that mailbox, else to "Mail attachments" at the top of that tree, made on first use. It needs a connection (no outbox row).
- **Default Drive folder per mailbox.** `PUT /mail/account/drive-folder` (and `/teams/{team}/mail/account/drive-folder` for Team admins) takes `{folderId}` or `{folderId: null}`: only a folder the caller sees inside the mailbox's own Drive (403 outside it). It is kept as the FileNode id (`mail_accounts.drive_folder_id`), so a rename or move inside that Drive keeps it; a folder deleted or moved out no longer counts and saving falls back to "Mail attachments". The account shows it as `driveFolder: {id, path}` or `null`.
- **Connections.** One IMAP session per `/jmap` POST and per scheduler run per account, opened lazily, closed at the end. SMTP opens per submission.
- **Fetching.** The scheduler fetches each account at a calm pace with a per-account interval and a per-instance concurrency cap. A user action in the app may trigger one immediate fetch of the open mailbox. A change rings the doorbell. The app never polls. All of this stays inside the request budget for shared hosting (Epic #2284).
- **Sending.** `EmailSubmission/set` sends through SMTP with Symfony mailer. Whether the provider files its own copy in Sent is learned per account, not per provider (`MailSentCopy`): after a send the server looks for the Message-ID in Sent. The account switches to "we append" only after several sends in a row where nothing was found, because a provider may file its copy later than one look lasts. "The provider files it" still looks every time and falls back to unknown when a look finds nothing, so Sent never ends up without the message. Greenhost does not file a copy (spike); Gmail is known to. Envelope From must match one of the account's identities.
- **Search.** `Email/query` with a `text` condition answers from the index (subject, addresses, preview) plus the provider's `SEARCH TEXT` in each folder (`MailProviderTextSearch`), time-bounded, with hits not yet indexed indexed first. A provider whose search index trails delivery (Cyrus, spike) can miss the newest mail for a while; a header lookup by Message-ID is always reliable. A folder or provider that fails makes the result incomplete, and the answer says so instead of failing.
- **Offline.** `mail` joins `STORAGE_APPS`. Its budget is per mailbox: preview window (1, 2, 5 or 10 years, or all; the steps chosen within the 1 to 10 years of #2642) and full-message window (1 month, 3 months, 1 year or all). Defaults: personal previews all, full 3 months; Team mailbox previews 1 year, full 1 month (`DEFAULT_TEAM_MAIL_WINDOWS`). Shared device: `off`. Attachments are never written, also not for drafts: a file picked on this device is uploaded when the draft is saved or sent, and that needs a connection. Lowering a window wipes the older part after a confirm with counts. Every write goes through the storage gate.
- **Outbox.** Flag changes, moves, deletes and sends are outbox rows. A send in `off` mode needs a connection.
- **Compose.** The suite's shared rich-text editor (`text-editor-core`). Sending builds `multipart/alternative` with HTML and a plain-text part. Replies quote the original as HTML; a plain-text original is quoted as text.
- **UI.** `mail-core` from `feat/mail-ui` keeps its pipeline: `operations` → controller → panes, and panes never import `@/lib/api/wgw`. Showing it in the app needs a UI review by the product lead.
- **File size.** No counted source file over 800 lines.

## Decisions since 2026-12-22

Made with the product lead while the chunks were built, and recorded in Epic #401, Decisions. The constraints above already follow them; this list says what was chosen and why it matters to a user.

- **Providers for v1.** The signed-in spike on one Dutch host (Greenhost) is enough to build and ship v1. Gmail, Fastmail and iCloud runs are a later check when test accounts exist; they never block a chunk.

- **Connect in three steps.** Minimal input is the rule. Step 1 asks only name, address and password; the server finds the servers itself, in this order: the bundled provider catalog, the domain's own autoconfig, RFC 6186 SRV records, the catalog by MX host, guesses on the domain the MX hosts belong to (a domain hosted at a provider the catalog does not know), then guesses on the address domain. The domain is never sent to a third party (no live ISPDB lookup). Ports of each candidate list are checked at once before any login, so the password only goes to servers that answer. A server that refuses the password keeps the user on step 1. Step 2 asks only the IMAP and SMTP host names and tries the usual ports, TLS modes and username forms. Step 3 is the full manual form. Every probe goes through the outbound-host guard.
- **Microsoft personal accounts.** Outlook.com, Hotmail, Live and MSN turned off password sign-in for IMAP. Discovery answers `notSupported` for them without sending the password, and the dialog says they are not supported yet (OAuth is phase 2).
- **Unified views.** The top of the Mail sidebar has Unread (all mailboxes, live count), All inboxes, All drafts, All sent, Trash and Spam across mailboxes. Each mailbox keeps its own folders below.
- **Folder roles.** Settings → Mail maps Inbox, Sent, Drafts, Trash, Spam and Archive per mailbox, filled from SPECIAL-USE and name rules, with a server-side override and a "create folder" action. Changing Sent resets the Sent-copy probe.
- **Compose.** Reply, Reply all and Forward open in the compose dialog; there is no inline composer. The Send menu has Save as draft (also Cmd+S).
- **Remote images.** Default "Ask". Per message: load images, or always load from this sender (stored per user on the server). They load only through our HMAC-signed image proxy, with a shared disk cache (1 to 30 days, LRU cap, negative cache) and a long private max-age. The proxy fetches a URL taken from a message, so it goes through `SsrfSafeHttpFetcher`: every resolved address is checked by `PublicIp` (`inet_pton`, IPv4-mapped IPv6 judged as IPv4, NAT64 and 6to4 prefixes, only global ranges, so no shared address space) and the connection goes to the checked address. Inline `cid:` images always show.
- **Attachments to Drive.** The attachment button splits into Download, Save to Drive (the mailbox's default folder) and Save to Drive… (the Drive picker). The default folder is set per mailbox in Settings → Mail; a personal mailbox defaults to "Mail attachments" in the personal Drive, a Team mailbox to the Team Drive. A folder in Trash or an archive does not count. The copy happens on the server.
- **Full mailbox offline.** No cap on messages or folders. The per-mailbox windows live in the user's Settings → Mail.
- **Offline drafts.** A draft saved without a connection is queued in the outbox, survives a reload, is adopted by another tab's open compose, is stored once in Drafts, and stays through Send then Undo. Its attachments come along only as blobs already on the server (forwarded ones, or files uploaded by an earlier save); nothing is written to the device, and a draft with a newly picked file says that saving it needs a connection. A save that still fails shows an error and keeps the dialog open; it is never lost quietly.
- **Snooze and Send later.** Both run on the server, on the per-minute scheduler (`schedule:run` from cron), so they survive a reload and work with the app closed.

## Edge cases

- UIDVALIDITY changes while the app is offline with queued flag changes: the queued rows fail as `notFound` and the user sees which ones were not applied.
- A message moved by another mail program: with MOVE and UIDPLUS it keeps its id, otherwise it disappears and reappears, and an open detail view follows it by Message-ID.
- Provider without CONDSTORE and a very large mailbox: first fill is paged and lazy per mailbox; flag sync covers only the window.
- Provider that copies sent mail to Sent itself: no double copy.
- Wrong password or revoked app password: the account shows "needs attention", fetching stops for that account, other accounts go on.
- A message larger than the body limit: the preview shows, the body downloads on demand and is not stored offline.
- HTML mail with remote images: images stay blocked until the user allows them (the existing `mail-html-frame` behavior).
  - "Always from this sender" is a server-side list per user (`GET`/`POST /mail/image-senders`, `DELETE /mail/image-senders/{id}`), for every mailbox they read, so each device agrees. Addresses are lower-case, at most 1000, and never in a URL. Allowed images still load through the image proxy.
- Shared device sign-out with unsent mail in the outbox: the sign-out confirm counts it.
- Team mailbox removed or a member leaves the Team: the local copy of that mailbox is wiped on the next connection.
- Two Team members change the same message at once: last write wins on flags; a move of an already moved message answers `notFound` and the client refetches.
- A Team admin changes the Team mailbox password while members have queued sends: the queued sends retry with the new secret; members never see it.
