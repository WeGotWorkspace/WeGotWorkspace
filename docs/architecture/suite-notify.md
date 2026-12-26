# Suite notify pipeline

Canonical reference for the in-process mutation envelope, LAMP-safe notify delivery, and the first producers (VALARM due alerts, Doc share, chat message-posted). Tracker: Epic [#741](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/741). Product Goals: in-app alerts [Product#13](https://github.com/WeGotWorkspace/Product/issues/13), Doc share/comment [Product#46](https://github.com/WeGotWorkspace/Product/issues/46), closed-tab Calendar push [Product#32](https://github.com/WeGotWorkspace/Product/issues/32). VAPID primitives: chore [#495](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/495).

> **Proposed:** [notifications.md](notifications.md) sets one architecture for silent and active news. This pipeline stays the server side of active news. The in-app delivery below (15 s inbox poll, `notify-hint`) moves to JMAP Push with a `Notification` type, a mesh `check-now`, and in-app toasts ([jmap-push.md](jmap-push.md)).

---

## Envelope

`App\Events\WorkspaceEvent` is a PHP DTO at dispatch time. Fields: `eventId`, `actor`, `domain`, `action`, `target`, `timestamp`, `data`, `visibility` (`internal` | `external-safe`).

There is **no** generic `events` table and **no** `tenant_id`. Notify persists inbox rows; nothing else stores the raw envelope.

## Dual dispatch

Two entry points, never mixed:

1. **DAV HTTP** — `EventDispatchPlugin` on `afterMethod:{PUT,PATCH,MKCOL,DELETE,MOVE,COPY}`. Skip non-2xx. Skip empty actor. Isolate exceptions (do not copy `SearchIndexPlugin` throw-through).
2. **REST / JMAP / MCP / Chat** — `EventDispatch::fire` / `fireMutation` beside existing `BestEffortSearchIndexSync` call sites. Chat is DAV-hidden (`ChatMessageRepository::create` only). Mail is not instrumented.

`EventDispatch::fire` is best-effort: listener exceptions are logged as `event_dispatch_failed` and never fail the write. Listeners are an explicit list in `AppServiceProvider` (`NotifyListener` only in this pass).

Search stays on `BestEffortSearchIndexSync`. Do not migrate the indexer onto this hook.

Drive disk I/O is `WgwStorage::files()`. Observation hooks are **three**: `FileNodeSetService`, `DriveService`, and the DAV `FileNodeIndexPlugin` / `EventDispatchPlugin`. Calendar / Contacts / Notes / Tasks mutate via CalPDO / CardPDO only.

## Notify curation

`NotifyListener` allow-list:

| domain     | action                |
| ---------- | --------------------- |
| `docs`     | `shared`              |
| `docs`     | `thread_activity`     |
| `docs`     | `mentioned`           |
| `sheets`   | `mentioned`           |
| `calendar` | `alert_due`           |
| `calendar` | `invite`              |
| `calendar` | `rsvp`                |
| `calendar` | `shared`              |
| `notes`    | `shared`              |
| `tasks`    | `alert_due`           |
| `tasks`    | `list_shared`         |
| `tasks`    | `status_changed`      |
| `tasks`    | `assigned`            |
| `tasks`    | `mentioned`           |
| `chat`     | `message_posted`      |
| `chat`     | `mentioned`           |
| `meet`     | `started`             |
| `security` | `app_password_needed` |

Recipients come from `$event->data['recipients']`. The actor is never notified. Inbox uniqueness is `(principal, dedupe_key)`. Events may set `supersede` to refresh an existing row (for a kind with a source: references, the neutral title and a null body; for other kinds: the copied facts, title and body; in both cases `navigate`, `tag` and unread) or `clear` to delete it (CANCEL).

## Storage (`wgw`)

- `notifications` — inbox row per principal: for a kind with a source: references in `data`, the kind's neutral line as `title`, a null `body`; for other kinds the copied facts, title and body; in-app `navigate`, `tag`, `read_at`. The text is built when the row is read or pushed (see [Rows point at their source](#rows-point-at-their-source)).
- `notification_deliveries` — short-lived delivery state. One `local` row per inbox row (`due_at`, `acked_at`, `sent_at`): due ~20s after create so a visible tab can ack before VAPID (grace must stay longer than the 15s inbox poll). One `vapid` row per inbox row and subscription that got the push (`endpoint_hash`, #1670), so no subscription gets the same push twice. The local row is marked `sent_at` once no receiving subscription is still open; until then the sweep retries only the open ones.
- **Urgent news (#1670):** `meet.started` skips the grace. `NotifyListener` makes its local row due after a 5 s hold and defers one `UrgentPushService` send per event to after the response: at most 20 subscriptions (round-robin over recipients, newest first), all at once over curl multi, within 1.5 s. What is left stays due for the sweep. Design: [notifications.md](notifications.md) ("Urgent active news").
- `push_subscriptions` — principal + endpoint; prune when the push service rejects the subscription for good (400 invalid, 403 VAPID key mismatch, 404/410 expired).

## Rows point at their source

Rollout of [#3034](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3034) (spec: [.agents/specs/3034-notification-references/](../../.agents/specs/3034-notification-references/spec.md)). A kind with a `NotificationSource` stores what the row is about, not the words of the thing. Other kinds still store copied facts, a title and a body; they move over one at a time.

- **Kinds with a source.** Sources live in `app/Services/Notify/Sources/` and are tagged `NotificationSource::TAG` in `AppServiceProvider`: chat (`ChatNotificationSource`), Meet (`MeetNotificationSource`), reminders (`AlertDueNotificationSource`), task notices and mentions (`TaskNoticeNotificationSource`, `TaskMentionNotificationSource`) and collection shares (`CollectionSharedNotificationSource`). For these, `data` keeps references and facts that nobody typed (ids, usernames, enums, counts, dates). `NotificationSource::references()` is an allow-list: `NotifyListener::upsertInbox` stores only those keys. `title` is the kind's neutral line (`NotificationNeutralTitle`, the column is `NOT NULL`) and `body` is null.
- **Kinds without a source (yet).** `docs.shared`, `docs.thread_activity`, `docs.mentioned`, `sheets.mentioned`, `calendar.invite`, `calendar.rsvp` and `security.app_password_needed` go through `NotifyListener::copyForWrite`. Their rows still hold the copied facts (`actor`, `summary`, `snippet`, `fileName`, `path`, `location`, ...) and a formatted title and body, and keep showing them when the source is gone. `navigate` for Docs thread activity is `/docs?id=<nodeId>`, and falls back to `/docs?file=<path>` when the file has no node id.
- **Where the text comes from.** Every serialize path calls `NotificationViews`: the inbox (`NotificationInboxService::list`, and `serialize` for `POST /notifications/{id}/ack`), the VAPID sweep (`VapidPushService::pushPayload`) and the urgent send (`UrgentPushService`). `prime()` groups the rows by source and reader and calls each source's `resolve($reader, $rows)` once; `of()` then returns the row's `data`, `title` and `body` at no further cost. A source reads the source as it is now, as the reader may see it, and returns the `data` keys the formatters read. `NotificationCopyFormatter`, the client's `formatNotificationCopy` and the service worker word them as before. For a kind with a source, an edited source shows its new text. A row of a kind without a source (Docs, Sheets, calendar invite and RSVP, `security.app_password_needed`) is served from its stored facts.
- **Gone or hidden.** For a kind with a source, when the source is deleted or the reader may no longer see it, the row is served with `data: null`, the neutral line as `title` and `body: null`. The two cases look the same. A source that throws logs `notification_source_failed` and gives the neutral line for that row only (the batch is retried row by row); it never fails the inbox.
- **Rows from before.** A source handles a row only when it holds the references it needs and none of the kind's old text keys (`handles()`). Any other row is served from its stored facts. There is no migration yet that rewrites existing rows, so they keep their copies until `NotificationRetention` removes them.
- **Query budget.** A source costs a fixed number of queries per batch, never one per row. A 100-row inbox stays within 20 queries (`NotificationInboxQueryBudgetTest`). The VAPID sweep resolves its up to 100 due rows in one batch per run.
- **Someone from outside.** They only get the kinds in `ExternalNotifications::ACTIONS` (replies and mentions on files they can read, a mention in a channel they are on). `ExternalNotifications::filter` runs on the resolved `data`, so `path` never reaches their bell or push, and `scope()` drops `projectId` and `groupSlug`.
- **Sweeps.** `NotificationAccessSweep` deletes rows about a revoked file or folder, matched by `data->path`, whose reader fails `mayView`. `NotificationTeamSweep` (by `group_slug`) and `NotificationRetention` (90 days) remove the rest. A kind with a source shows the neutral line once the reader loses access, and the row stays until a sweep or retention removes it. Docs and Sheets copies have no source yet, so a revoke does not change their text until `NotificationAccessSweep` deletes them.

### Adding a source for a new kind

1. Add the kind to the `NotifyListener` allow-list (and the table above) and its neutral line to `NotificationNeutralTitle`.
2. Have the producer pass ids, not words: the ids that find the source, the actor's username, and only non-text facts.
3. Implement `NotificationSource` in `app/Services/Notify/Sources/`: `kinds()`; `references()`, the allow-list of keys to store; `handles()`, true only when the references are present and no copied text key is; `resolve($reader, $rows)`, the `data` keys the formatters read, keyed by row id, null when the source is gone or the reader may not see it. Read as the reader with an access-aware read, in batch form: a fixed number of queries per call, whatever the number of rows.
4. Word it in `NotificationCopyFormatter` and the client's `format-notification-copy.ts` when the kind is new to them.
5. Tag the class in `AppServiceProvider` (`NotificationSource::TAG`).
6. Test: a `*ReferencesTest` for the stored keys and for a live, a deleted and a hidden source; add the kind with real rows about distinct subjects to `NotificationInboxQueryBudgetTest`.

## LAMP scheduler

Shared hosting: cron `* * * * * php packages/api/artisan schedule:run`. Laravel `withSchedule` runs `wgw:notify:due-alarms` and `wgw:notify:vapid-sweep` every minute (`withoutOverlapping()`). **No** `queue:work` daemon. Docker install and `compose.dev.yml` include a sidecar that loops `schedule:run` every 60 seconds.

## In-app delivery

- **Tier 1 (a window the user is looking at, or a Meet call):** the inbox poll (~15s) **local-acks** unread rows so VAPID skips them on every device. A window acks only while `document.visibilityState === 'visible'`, or while it holds the user's live Meet call (`MeetCallStore` status `in-call`; the lobby does not count), also when that call window is behind another app. A window that becomes visible or joins a call acks the unread rows it already listed; on becoming visible it also re-fetches the inbox, so rows that arrived after its last (throttled) hidden poll are acked within the grace. All unread rows not yet acked go in one `POST /notifications/local-ack` (at most 100 ids; ids that are not the caller's are ignored), and the browser remembers what it acked across reloads and tabs, so a load costs at most one request (#1826). A failed ack is retried on the next poll or visibility change. There is no idle timer: a visible window on an unattended screen still acks. Gate: `notifications-core/src/local-ack-gate.ts`; wiring: `use-notifications-local-ack.ts`. This includes Meet (`/meet` hides the suite tray but the host still polls) and a visible installed PWA. A visible window plays the inbox chime and pulses the badge; it shows no OS notification. Open tabs also wake on a principal-mesh `check-now` (#1662, same room as Meet chat acceleration): the writer sends it to the users the request notified; recipients ask the server sooner — the mesh carries no inbox data.
- **Read:** clicking a row, "Mark all read", or opening what a row points at (a Meet channel or DM, a shared doc) marks rows read with one `POST /notifications/ack` for all of them (at most 100 ids; ids that are not the caller's are ignored, #2154). It sets `read_at`, acks the local delivery and moves the `Notification` state once. A failed request is retried after 2, 10 and 30 s and then on every inbox refresh; until the server confirms, and for 30 s after, the rows stay out of the tray so they do not come back as unread. The queue is in memory only: after a reload, a row whose ack never got through shows as unread again. Wiring: `notifications-core/src/use-notifications-read-ack.ts`. `POST /notifications/{id}/ack` stays for single rows.
- **Tier 2 (hidden window, no call):** the window keeps polling and updates the bell, but it does not ack and creates no page-level `new Notification()`. The service-worker push below is the only OS notification path. Its payload `tag` is the inbox row `tag`, or the row id when there is none, so a device shows one notification per tag: a superseding row replaces the earlier one instead of stacking.
- **VAPID:** install-scoped keypair (`wgw-content/keys/vapid-*.txt` or `WGW_VAPID_*`). Custom service worker (`injectManifest` + `src/sw.ts`) handles `push` / `notificationclick` / `pushsubscriptionchange`. Vite dev on localhost registers that worker (`devOptions.enabled`, `type: "module"`) so sweep payloads reach `http://127.0.0.1:5173`; Docker HTTPS (`*.localhost`) is also a secure origin. Payload shape is `application/notification+json` (`title`, `body`, `navigate`, `tag`, `renotify`, `app_badge`). The signed-in host requests Notification permission once (`default` only) and then `pushManager.subscribe`s (reusing `getSubscription()` when present) so a `push_subscriptions` row exists for this origin. Sign-out deletes that row and unsubscribes the browser. The browser records which account last posted its subscription (`wgw.push.subscriber`). When a different account signs in after a session ended without sign-out, the client unsubscribes and subscribes again instead of reusing the endpoint. After that replacement the old endpoint is dead, so the server prunes the previous account's row once the push service rejects it. A subscription with no record (first visit after this was added) is posted as-is, because re-subscribing outside a user gesture can fail in Safari. If a previous account's row already points at that endpoint, both rows stay and both accounts' pushes reach this browser until the subscription changes or that account signs out. The server keeps one row per account and endpoint, and a POST never removes another account's row (see Member sign-out in `packages/apps/docs/offline-platform.md`). Permission granted is **not** enough — Safari in particular must persist a `web.push.apple.com` endpoint. The subscribe request and every send check the endpoint against an allow-list of push-service hosts (SSRF guard, #1150): `fcm.googleapis.com`, `push.services.mozilla.com`, `push.apple.com` and `notify.windows.com` with their subdomains, plus the exact host `jmt17.google.com`, which Chromium uses on every channel except Stable (#1891). A stored row whose host is no longer allowed is pruned on the next send. VAPID subject defaults to `mailto:noreply@example.com` (Safari Web Push rejects `@localhost`). PHP needs `gmp` or `bcmath` for VAPID signatures; without them `minishlink/web-push` warns and Laravel debug used to abort the send. The sweep takes up to 100 due deliveries per run, oldest `due_at` first. A failed send (timeout, 413, 429, 5xx) does not mark `sent_at`; it moves `due_at` back by the delivery's age (at least 60s), so retries back off and newer deliveries go first. A delivery still unsent one hour after it was created is deleted. A permanent rejection prunes the subscription instead; the signed-in client posts its subscription again on its next visit. Web Push reaches every device when no window of that principal was visible or in a Meet call during the 20s local-ack grace. A hidden tab or a minimized PWA no longer holds push back. Push lands ~20–80s after the event (20s local-ack grace, then up to one 60s cron tick).
- **Subscription rotation (`pushsubscriptionchange`, [#1604](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/1604)):** browsers may replace or expire a push subscription without an open window. `sw.ts` hands the event to `notifications-core/src/push-subscription-change.ts`, which:
  1. **Gets its own access token.** The window keeps the bearer JWT in `localStorage`, which a worker cannot read. A same-origin worker `fetch` does carry the HttpOnly `wgw_refresh` cookie (`SameSite=Strict`, path `/api/v1/auth`), so the worker posts `POST /auth/refresh` itself. It holds the same Web Lock as the tabs (`AUTH_REFRESH_WEB_LOCK_NAME`, `wgw-auth-refresh`) so it never rotates the cookie under a tab. The server's replay grace window covers a browser without Web Locks. The rotated cookie lands in the shared cookie jar; open tabs keep their still-valid access token and refresh with the new cookie later. A background rotation therefore renews the refresh cookie (not the tab-side `refreshExpiresAt`).
  2. **Picks a subscription made with the current key.** It fetches `GET /notifications/push/vapid-public-key`, then uses `event.newSubscription` (or `pushManager.getSubscription()`) when its `applicationServerKey` matches. Otherwise it unsubscribes that one and calls `pushManager.subscribe` with the server key.
  3. **Tells the server.** It sends `POST /notifications/push/subscriptions` with the new endpoint, then `DELETE /notifications/push/subscriptions` for `event.oldSubscription` when the endpoint changed. DELETE uses the same POST + `X-HTTP-Method-Override` tunnel as `wgwFetch`. A failed DELETE is ignored; the sweep prunes the dead endpoint on 404/410.

  **Fallback (no new state):** when refresh is refused (signed out, refresh expired or revoked) or the worker is offline, the handler stops and stores nothing. The next signed-in window runs `ensurePushPermissionAndSubscribe()`, which reuses or creates the browser subscription and posts it, so the endpoint is back as soon as the app opens. `pushsubscriptionchange` is not Baseline and support differs per browser and version ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerGlobalScope/pushsubscriptionchange_event), [caniuse](https://caniuse.com/mdn-api_serviceworkerglobalscope_pushsubscriptionchange_event)). In a browser that never fires it, that window path is the only one. Each worker request has a 10 s timeout (`WORKER_FETCH_TIMEOUT_MS`), so a hung refresh cannot hold the shared lock and stall the tabs.

- **Push per installed app ([#1606](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/1606)):** there is one service worker at `/` and one manifest per app (`public/manifests/*.webmanifest`, `id` = `scope`). Only an iOS Home Screen app (`navigator.standalone`) has a subscription of its own, so only there does the subscribe request carry the app's manifest id; browser tabs and desktop or Android installed apps share one subscription per profile and always post `/` (`lib/notifications/push-scope.ts`).
  - **Which app:** the page uses the path and query its window was launched at (recorded in `main.tsx` before any redirect, kept in `sessionStorage`), so a sign-in redirect, an inbox click to another app, a service worker reload or logout in the same window does not change which app it is. A window whose first document is `/logout` or `/login` names no app, so the request leaves `scope` out (unknown), unless `/login?return=` points into an app. Without `sessionStorage`, each document uses its own path. Paths are normalised first (`/docs/../calendar` is Calendar).
  - **Server:** `push_subscriptions.scopes` keeps every scope one endpoint was posted from; `/` replaces them all (`PushScopes::merge`). Null is "unknown" (rows from before #1606, or a request without `scope`): it receives everything, and the first scope posted replaces it, so an iOS app installed before the upgrade becomes scoped on its next open. A request without `scope` never changes known scopes.
  - **Sweep:** a notification goes to subscriptions with `/` and to the app that opens it: the longest manifest scope that holds its normalised `navigate` (a shared folder, `docs.shared` with `/drive`, goes to the Drive app). Only a notification that opens `/` falls back to its domain: `docs` → `/docs`, `calendar` → `/calendar`, `tasks` → `/tasks`, `notes` → `/notes`, `chat` / `meet` → `/meet`. A path outside every app only reaches `/`. A delivery with no matching subscription is marked sent; one whose matching subscriptions all failed with a 5xx is retried.
  - **Payload and click:** each payload carries the `scope` it was sent under, and `navigate` is kept when it lies inside that scope (else the app's start). `notificationclick` reuses a window already inside the scope, otherwise opens a new one; for `/` it behaves as before.
  - **Rotation:** pages remember the scopes they posted in IndexedDB (`wgw-push-scope`). `pushsubscriptionchange`, and a page that replaces a subscription after a VAPID key change, post the new endpoint once per remembered scope (none remembered: no `scope`, so unknown). Logout forgets them.
  - **Where it applies:** iPhone and iPad only: each Home Screen app alerts about its own app. Desktop and Android keep receiving everything, as before. The in-app inbox stays suite-wide everywhere.

Chat-push (VAPID + `chat.message_posted`) is the beta closed-tab promise. Calendar closed-tab delivery is **not** — that remains Goal [Product#32](https://github.com/WeGotWorkspace/Product/issues/32).

## Producers

- **VALARM** — `AlertDueScheduler` scans `calendarobjects` with DISPLAY/AUDIO alarms in a ~now−90s…now+30s window. Actor is `system` so owners are not skipped. Dedupe `(principal, uid, occurrence, alarm_id)`.
- **Doc share** — `DriveShareService::{createShare,updateShare}` notifies **new** member sharees under a single `docs.shared` action (navigate `/docs` vs `/drive` by file type). Guest/public-link without a principal skipped.
- **Docs thread activity** — `DocsThreadEventEmitter` / `DocsThreadRepository` fires `docs.thread_activity` to path ACL owners ∪ thread participants (authors + people mentioned earlier in the thread, who follow it; a person mentioned in the current comment gets `docs.mentioned` instead). Navigate `/docs?id=<nodeId>` (falls back to `/docs?file=<path>` without a node id). Reactions / resolve / archive do not notify.
- **Mention rows (`docs|sheets|tasks.mentioned`, #2591)** — a Docs/Sheets comment (`DocsThreadEventEmitter`; `.ycsv`/`.csv` is `sheets`) or a task comment (`ThreadNotifier`) notifies the people it names, only if they may read the item (`mayView`, or the list audience). One superseding row per person per thread, at most 20 people per comment, never the author. See [mentions-data.md](mentions-data.md).
- **Chat** — `ChatMessageRepository::create` notifies roster via `chat.message_posted`. Mentioned users ∩ roster (− author) get `chat.mentioned` only (no dual row). Mentions persist as `X-WGW-MENTIONS`. In-call ephemeral mesh chat is not on this path.
- **Calendar invite** — `CalendarSchedulingService::deliverLocal` fans out `calendar.invite` when a local iTIP REQUEST lands in the invitee's schedule-inbox (does not replace that inbox). Invitee only; organizer skipped. Dedupe `calendar.invite:{uid}` with `supersede` on reschedule. CANCEL clears the tray row via the same action + `clear`.
- **Calendar RSVP** — same `deliverLocal` on `METHOD=REPLY` fans `calendar.rsvp` to the organizer. Skips when organizer is the writer (guest iMIP self-loop). Supersede per `uid`+attendee.
- **Collection access granted** — after `CalendarShareInvites::apply` on calendar / notebook / task-list `shareWith`, newly added sharees get `calendar.shared` / `notes.shared` / `tasks.list_shared` (add-only; revokes do not notify). REST/MCP v1 surface.
- **Task status** — `TaskRepository::{update,patch}` fires `tasks.status_changed` to list ACL owners (− actor) on `workflowStatus` change. CalDAV PUT out of scope for v1.
- **Task assigned** — `TaskChangeReactions` reads the task change set (`TaskChangeSet`) after every REST, MCP and CalDAV task write (CalDAV through `TaskChangeObserverPlugin`) and fires `tasks.assigned` to each newly added `u:` assignee who can edit the list (`TaskListAudience`), minus the actor. Supersede per task and assignee. Unassigning sends nothing (#2172).
- **Meet started** — first `MeetReservationService::markActivated` (`activated_at` null→set) fires `meet.started` once per room to channel roster + owner/creator principals + calendar attendees that resolve to an internal WGW principal (external mailto skipped).

## HTTP

OpenAPI-first under `/api/v1/notifications`. Tray-only UI — no new first SPA path segment, so `UiStaticServer` allowlist is unchanged. Deep links reuse existing `?return=` prefixes (`/calendar`, `/tasks`, `/docs`, `/drive`, `/meet`).

## Future: per-event delivery preferences

**Out of scope for #741 and the producer-expansion pass.** No prefs table, API, or UI yet. Keep the pipeline easy to extend so each allow-listed `domain.action` can later toggle **inbox** and **push** independently (e.g. Calendar: access grant → inbox on / push off; event invite → both on; meeting alarm → inbox off / push on).

### Preference key shape

- Scope: per **principal** (signed-in username).
- Event key: `domain.action` (same strings as `NotifyListener` allow-list / envelope — e.g. `calendar.invite`, `calendar.alert_due`).
- Channel: `inbox` | `push` — **independent** booleans.
- Lookup: `(principal, domain.action, channel) → bool`. Missing row → default (below).
- Do **not** key prefs on envelope `eventId`, dedupe key, or navigate path.

### Default matrix (matches today’s behavior)

Until a prefs store exists, treat every allow-listed action as:

| Channel | Default |
| ------- | ------- |
| `inbox` | **on**  |
| `push`  | **on**  |

That matches current code: `NotifyListener` always upserts a `notifications` row and schedules a `local` delivery; `VapidPushService::sweepDue` sends VAPID when the local-ack grace expires.

Product may later override **defaults** (not only user overrides) for noisy actions — e.g. `calendar.alert_due` / `tasks.alert_due` → inbox off / push on — without changing the key shape. Expansion catalog actions (`calendar.shared`, `docs.thread_activity`, …) should ship with the same both-on default unless product says otherwise.

### Where to evaluate (two gates)

Today inbox and push are **coupled**: every inbox create schedules local→VAPID; the push payload is resolved from a `notifications` row at send time. Independent toggles need **two** evaluation points:

1. **`NotifyListener` (create / clear path)** — resolve `inbox` for `(principal, domain.action)`.
   - `inbox` on → upsert / supersede / clear inbox rows as today.
   - `inbox` off → do **not** create (or keep) a tray-visible row; still honor `clear` / cancel so stale tray rows can disappear.
2. **`VapidPushService` (send path)** — resolve `push` for `(principal, domain.action)` using the notification’s stored `domain` + `action` (already on the row).
   - `push` off → skip Web Push; mark the due local delivery completed so the sweep does not retry forever.
   - `push` on + `inbox` on → today’s local-ack then VAPID race.
   - `push` on + `inbox` off → must still deliver a payload (title/body/navigate/tag). That implies loosening today’s assumption that every push rides a tray row — e.g. a push-only delivery that stores references and resolves them at send time, or a non-listed row. **Do not invent that schema now**; document it as the required seam when prefs land.

Also gate **scheduling** of the local delivery in `NotifyListener` when `push` is off and `inbox` is on (avoid useless cron work). Prefer one small future helper (e.g. `DeliveryPreference::allows($principal, $domain, $action, $channel)`) called from both sites — defaults-only until storage exists.

### What not to do now vs cheap seams

| Do **not** add now                                                                                       | Keep / prefer                                                                                                                |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Prefs table, OpenAPI, settings UI                                                                        | Stable `domain` + `action` on envelope and inbox rows (already present)                                                      |
| Speculative mute / digest / quiet-hours schema                                                           | Strict allow-list curation (`domain.action` stays the prefs grain)                                                           |
| Filtering the inbox GET as a substitute for “inbox off” (hides rows that should never have been written) | References on the row, resolved through `NotificationViews` at send time, so a push-only send words it like any push (#3034) |
| Coupling new producers to a prefs API                                                                    | Document expansion actions with the same key shape so defaults/overrides drop in later                                       |

See also the expansion plan note: [.agents/plans/suite-notify-inbox-expansion.md](../../.agents/plans/suite-notify-inbox-expansion.md) (Future prefs + optional Chore draft).
