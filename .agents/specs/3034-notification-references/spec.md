Source: #3034 (body-hash: 0e8f78d6)

# Notifications point to their source instead of copying its text

Technical translation of #3034 (Epic #3030, milestone "Less plaintext at rest"). Written against `origin/main` on 2026-12-24. Design only: the PR that adds these files changes no code.

## Goal

A `notifications` row stores what it is about (ids, the kind of event, and a few non-text facts), never the words of the thing. The title and body are built when the bell is read, and when a Web Push goes out, from the source as it is at that moment and as the recipient may see it. The API and push payloads keep their current shape, so the bell, toasts, mentions and the service worker show the same text as today. A row whose source is gone, or that the recipient can no longer see, shows a neutral line.

## Non-goals

- Changing which events notify whom (recipients, allow-list, dedupe, supersede, urgency).
- Changing the wording of any notification, or bringing the PHP and TypeScript wording in line where they already differ (for example "commented on" in the client, "left a comment on" in PHP).
- Localizing notification text. Text stays English, as today.
- Encrypting anything. This removes a copy; Epic #3030 covers encryption.
- Scrubbing old database backups or logs.
- Calendar scheduling notifications (`/calendars/scheduling/notifications`): a different store, not the `notifications` table.

## Affected packages

- `packages/api`: `NotifyListener`, the notify kinds, a new read-time resolver, `NotificationInboxService`, `VapidPushService`, `UrgentPushService`, `NotificationAccessSweep`, one data migration, OpenAPI description text.
- `packages/apps`: no behaviour change expected. Tests only, to pin that a row without `data` shows its `title`.
- `docs`: `docs/architecture/suite-notify.md`, `docs/architecture/notifications.md`.

## Technical constraints

### 1. What the code does today

- `NotifyListener::upsertInbox` stores `data` (event data minus a deny-list of control keys), plus `title` and `body` built by `NotificationCopyFormatter` at write time (`packages/api/app/Events/NotifyListener.php:144`, `:148`, `:156` supersede, `:175` create). The deny-list is `NotificationCopyFormatter::factsFromEventData` (`NotificationCopyFormatter.php:79`): any new key a producer adds is stored.
- On read, `title` and `body` columns are ignored whenever `data` is non-empty: `NotificationCopyFormatter::forNotification` formats again from `data` (`NotificationCopyFormatter.php:21`). The columns are already a redundant copy.
- The inbox (`GET /notifications`, `NotificationInboxService::list`, newest 100 rows, `NotificationInboxService.php:31`) returns `data`, `title` and `body`. The client words the bell row itself from `data` (`packages/apps/src/notifications-core/src/format-notification-copy.ts:56`) and uses `title`/`body` only when `data` is empty. Mentions (`mentions.ts:57`), chat grouping (`chat-notification-channel.ts`, `group-chat-notifications.ts`), the avatar (`notification-item.tsx:22`, `data.actorUsername`), mark-read-on-open (`lib/notifications/notification-consume-match.ts:51`, `data.path`) and the RSVP link (`notification-destination.ts:18`, `data.uid`) also read `data`.
- Web Push is built at send time from the stored row (`VapidPushService::pushPayload`, `VapidPushService.php:309`) and also ships `data` (`:344`). The service worker words the OS notification from `data` on the device, in its time zone (`packages/apps/src/sw.ts:132`). Urgent `meet.started` uses the same payload right after the response (`UrgentPushService.php:85`).
- No email digest reads notifications. No MCP tool or JMAP method reads them; JMAP push only carries an inbox change marker (`InboxPushSource.php:27`).
- Two sweeps delete rows on access loss: `NotificationAccessSweep` by `data->path` for `docs`/`sheets` (`NotificationAccessSweep.php:40`), `NotificationTeamSweep` by `group_slug` (`NotificationTeamSweep.php:26`). `NotificationRetention` deletes rows after 90 days and names the stored copies as its reason (`NotificationRetention.php:13`).
- For someone from outside, `ExternalNotifications::facts` drops `data.path` and `navigate` drops `?file=` (`ExternalNotifications.php:32`, `:54`).

### 2. Per kind: what is copied today, what replaces it

"Actor" is a display name looked up at write time (`Principal::displayname`), or for an external RSVP the attendee's CN from the email. "Keep" are facts that stay stored: ids, enums, counts and dates.

| Kind (`domain.action`) | Producer | Source text stored today | Store instead (references) | Resolve at read from | Recipient check at read |
|---|---|---|---|---|---|
| `chat.message_posted` | `ChatMessagePostedNotify` (`app/Services/Chat`), `ChatMessageRepository.php:692` | actor, `channelName`, `snippet` (first 140 chars) | `actorUsername`, `channelUri`, `channelKind`, `isDm`, `channelScope`, `messageId` (new; today only inside `tag`, `ChatMessagePostedNotify.php:62`), `attachmentCount` and `fileCount` (counts, kept per Decision 3; photo-only copy reads them) | message VJOURNAL by uid in that channel (body, attachment and file counts, tombstone); channel `displayname` | the reader's open channels, once per batch: `ChatChannelRepository::accessibleChatInstances` (`:536`), keyed by instance `uri`, which equals the stored `channelUri` (sharee copies are re-pointed at the owner's uri). A row whose `channelUri` is not among them is unseen |
| `chat.mentioned` | `ChatMentionedNotify` | same as above | same, plus `mentions` (usernames) | same | same |
| `meet.started` | `MeetStartedNotify`, `MeetReservationService.php:218` | actor, `roomName` (added by the caller, `:228`) | `actorUsername`, `room`, `channelUri`, `kind`, `uid` of the reservation event (new, for attendees; `MeetReservation` stores none, so B1 finds it with the same `CalendarObjectFacts::MEET_ROOM` lookup as section 6) | the room name by the same rules as `MeetReservationService::roomName` (`:344`): the channel's `displayname` via `MeetChannelJoinPolicy::resolveChannelForRoom`, but none for a DM, a room in no channel, or a name that is empty or equals the room id (then the row shows the actor-only line, as today) | channel roster, as chat. Calendar attendees are notified too (`MeetReservationService.php:268`) and may not be on the roster: for them, the room name resolves when they hold the reservation event by `uid` in a calendar they own (as `calendar.invite`); otherwise neutral line. |
| `docs.shared` | `DocsSharedNotify`, `DriveShareNotifier.php:48` | actor, `path`, `fileName` | `actorUsername`, `shareId`, `nodeId` (new; a file or a folder) | `JmapFileNode` by `node_id` (live `storage_key`, `name`) | `DriveShareAuthorizer::mayView` (`:51`) on the current path |
| `docs.thread_activity` | `DocsThreadActivityNotify`, `DocsThreadEventEmitter.php:75` | actor, `path`, `fileName`, `snippet` | `actorUsername`, `nodeId`, `threadId`, `messageId`, `kind`, `isReply` | file node as above; the thread message body in the doc's thread pool | `mayView` |
| `docs.mentioned`, `sheets.mentioned` | `DocsThreadEventEmitter::mentioned` (`:105`), copy in `ThreadMentionedNotify` | actor, `summary` (file name), `path`, `snippet` | `actorUsername`, `nodeId`, `subjectId` (thread id), `messageId` (new; not passed today), `kind` | as above | `mayView` |
| `tasks.mentioned` | `ThreadNotifier::mentioned` (`ThreadNotifier.php:53`) | actor, `summary` (task title), `snippet` | `actorUsername`, `subjectId` (task id), `entryId` (new; `ThreadRepository::post` has it at `:77` but does not pass it, `:116`) | `TaskThreadSubject::resolve` for the label; the entry body from the task thread | `resolve($username, …)` returns null when unseen |
| `tasks.assigned` | `TaskAssignedNotify` | actor, `summary` (task title) | `actorUsername`, `taskId` | `TaskRepository::locate` (`:184`) | `locate($username, …)` |
| `tasks.status_changed` | `TaskStatusChangedNotify`, `TaskRepository.php:650` | actor, `summary` | `actorUsername`, `taskId`, `taskListId` (stored today, kept and emitted again), `fromStatus`, `toStatus` | `TaskRepository::locate` | `locate` |
| `calendar.alert_due`, `tasks.alert_due` | `AlertDueNotify`, `AlertDueScheduler.php:244` | `summary` | `uid` (new; today only inside `dedupe_key`/`tag`), `start`, `end` | the VEVENT/VTODO by uid (the occurrence override when there is one) | object in a calendar or list the recipient owns, where `AlertDueScheduler` found it (reminders only go to owners); a calendar the recipient can still read but no longer owns reads as gone (owner-only rule confirmed by the product owner on 2026-12-26, decision 20 on #3034) |
| `calendar.invite` | `CalendarInviteNotify`, `CalendarSchedulingNotifier.php:44` | actor (organizer), `summary`, `location` | `organizerUsername` (new), `uid` (new; today in `navigate`/`tag`), `start`, `end` | the recipient's own copy of the event by uid (`SUMMARY`, `LOCATION`); the actor is the display name of `organizerUsername`, as `CalendarInviteNotify::organizerLabel` (`:112`) words it today, never the `ORGANIZER` `CN` | object in a calendar owned by the recipient (local delivery writes the copy onto a calendar the recipient owns) |
| `calendar.rsvp` | `CalendarRsvpNotify`, `CalendarSchedulingNotifier.php:88`, `ImipReplyIngest.php:385` | actor (display name or the email's CN, `ImipReplyIngest.php:377`), `summary` | `attendee` (username, or email address for an external guest), `uid`, `participationStatus`, `start`, `end` | the organizer's event by uid, found as reply delivery finds it, `CalendarSchedulingObjects::organizerEvent` (`:94`: personal calendars, then Team calendars, calendars shared with write access, collaborator Project calendars) (`SUMMARY`). The actor as today: for a local attendee the display name of the stored username (`Principal::displayname`, as `CalendarRsvpNotify::actorLabel` does, `:144`), never the event's `CN`, which is optional and can differ; for an external guest the `CN` of the `ATTENDEE` whose address is the stored email (not the first attendee), else that email | that same `organizerEvent` lookup for the recipient: no event found is the neutral line |
| `calendar.shared`, `notes.shared`, `tasks.list_shared` | `CollectionSharedNotify`, `CalendarRepository.php:559`, `NotebookRepository.php:510`, `TaskListRepository.php:416` | actor, `collectionName` and its alias (`calendarName`, `notebookName`, `listName`) | `actorUsername`, today's id under today's key (`calendarId`, `notebookId` or `taskListId`: the owner's mapped api id, as `CalendarRepository.php:549` writes it, not the sharee's JMAP id; unchanged), the internal calendar id under a new key (`internalCalendarId`), through which the name is resolved, `access` | the recipient's own `calendarinstances` row for that calendar (`displayname`) | that row exists only while the share does |
| `security.app_password_needed` | `SecurityPolicyAdmin.php:193` | system `title`/`body` with a date; not user text | `deadline` (`now` or a date) | nothing: worded from the fact by a new `NotificationCopyFormatter` case that keeps today's text. `NotifyListener::defaultTitle` has no case for it (its neutral line is "Notification"), and the client's `default` branch shows the server-built `title`, so this formatter case is what keeps the words | none |

### 3. Write path

- Each kind declares the keys it may store (an allow-list). `NotifyListener` stores only those; `factsFromEventData` stops being a deny-list. A producer that adds a text key later cannot reach the row by accident.
- Producers may keep passing text in the event (the actor label, the summary): it is needed for nothing at write time and is dropped. Producers add the missing ids from the table above.
- `title` stores the kind's neutral line (today's `NotifyListener::defaultTitle`, `NotifyListener.php:253`); `body` stores null. The column stays (`title` is `NOT NULL`, migration `2026_09_12_000390`, line 19), so an older build reading new rows shows a neutral line instead of failing.
- A file kind always has a node id at write time. Today it can be missing: `DocsThreadEventEmitter` passes `liveByKey(...)?->node_id` (`:84`, `:100`), which is null for a live file the index has not seen yet. The producer instead gets the node the way `DriveFileNodeLocator` does (`DriveFileNodeLocator.php:76`): `liveByKey($key) ?? recordCreate($key, null, null, WriteKind::Discovered)`, the lazy self-heal the file reads already use. `$key` is the storage key, not the virtual path the events carry: `StoragePaths::virtualToStorageKey($path)` (the normalized path without its leading slash, as `DocsThreadEventEmitter` already does with `ltrim($path, '/')`). A leading slash makes `recordCreate` return null and the producer would skip a live doc. The lookup covers folders as well as files: `docs.shared` also fires for a folder. Only when that still yields no node (the file or folder is gone) does it skip the notification.
- `navigate` never holds a path: with a node id always known, the Docs fallback `/docs?file=<path>` (`DocsThreadActivityNotify.php:118`) goes away. Every other `navigate` already holds only ids.

### 4. Read path

- `NotificationViews` (chunk A, #3114) dispatches each row to a `NotificationSource` registered for its kind. Each source turns stored references into the same `data` keys the client reads today (`actor`, `actorUsername`, `summary`, `snippet`, `channelName`, `fileName`, `path`, `location`, `roomName`, the per-domain api ids, …), for one recipient and a batch of rows. `NotificationCopyFormatter` and the client formatter keep working unchanged on that `data`.
- Old rows and new rows: rows written before the B chunks already carry some ids next to their text (`channelUri`, `threadId`, `uid`, `taskId`). A source therefore handles a row only when the row has the references it needs to find the source (the message, node, task or event id, plus the channel for chat) and none of its text keys (`NotificationSource::handles`). The actor is not among the required references: where the source names its author, rows rewritten by chunk D carry no `actorUsername`; any other row is served from its stored facts, as today, until chunk D rewrites it. Keying off the presence of an id alone would send old rows to the neutral line.
- Every serialize path resolves: `NotificationInboxService::serialize`, which serves both `list` and `POST /notifications/{id}/ack` (`NotificationInboxService.php:66`, `:157`), `VapidPushService::pushPayload` and `UrgentPushService`. `ExternalNotifications::facts` (`:54`) runs after resolving, so `path` still never reaches someone from outside.
- Every lookup is made as the recipient: the resolver uses the access-aware reads in the table (chat roster, `mayView`, task locator, calendars the recipient can reach; for reminders, only the calendars and lists the recipient owns, see the table). A source the recipient cannot see is treated exactly like a deleted one: no text, no hint that it still exists.
- Gone or unseen source: the row is served with `data: null`, `title` = the neutral line, `body: null`. The bell and the service worker already fall back to `title`/`body` when `data` is null (`format-notification-copy.ts:61`, `sw.ts:132`), so the client needs no change. Navigation still uses `navigate`; the target app shows its own "not found".
- A resolver that throws for one row logs and returns the neutral line for that row; it never fails the inbox.
- A chat message that was deleted is a tombstone (`deletedAt`, read at `ChatMessageRepository.php:271`, `:314`): resolved as gone.

### 5. Performance

- The inbox reads at most 100 rows. Rows are grouped by source and reader, and each source does one batched query per source type: calendar objects by `uid IN (…)`, file nodes by `node_id IN (…)`, task objects by uid, display names via one `principals` query (`ThreadAuthorNames::lookup`).
- Access checks are batched too, not only memoised: memoising does not bound the cost when 100 rows are about 100 different docs or tasks. `DriveShareAuthorizer::mayView`, `TaskRepository::locate` and `TaskThreadSubject::resolve` each run per subject today, so each B chunk adds a batch form for its source (for files: the reader's visible roots once, then a prefix match per path; for tasks: the lists the reader can reach once, then a match per task).
- Chat must not use `ChatMessageRepository::getByIds`: it loads and sorts every message in the channel (`sortedChannelMessages`, `:476`). The resolver loads only the wanted VJOURNAL rows by uid.
- Budget: a 100-row inbox mixing every kind, with every row about a different subject, costs at most 20 queries (today: 2). Each source costs a fixed number of queries whatever the row count, so the total grows with the number of sources, never with the rows; lookups two sources share (who is from outside, ORGANIZER addresses) run once. A query-count test pins it with distinct subjects, so it measures the worst case.
- The inbox is fetched on the push marker and only polls every 15 s while push is down (`packages/apps/src/notifications-core/src/notifications-provider.tsx:325`), and one tab fetches for all tabs (`inbox-fan-out.ts`), so the extra cost is per change, not per second.
- The VAPID sweep handles up to 100 due deliveries per run (`VapidPushService.php:18`); it resolves those rows in one batch per run.

### 6. Existing rows

- One data migration rewrites rows in batches: references are kept or recovered per kind (table below), text keys are removed, `title` becomes the neutral line and `body` null. A row whose reference cannot be recovered keeps only the neutral line (Decision 2).
- The actor is not a reference where the source names it: a chat message, a doc comment and a task thread entry each have an author, and a calendar event has its `ORGANIZER`. For those kinds the source resolves the actor at read time and D needs no username. Where the source does not name the actor, D matches the stored display name to exactly one principal's display name; with no single match the row keeps no actor, and the formatters show "Someone", as they do for a deleted account.

| Kind | Recovered by chunk D |
|---|---|
| `chat.message_posted` | `messageId` from `tag` (`chat.message:<uid>`); the other ids are on `data` |
| `chat.mentioned` | `messageId` is on `data` (also in `tag`, `chat.mentioned:<uid>`) |
| `meet.started` | `room` and `channelUri` are on `data`; `uid` from the VEVENTs whose conference room is `data.room` (the `CalendarObjectFacts::MEET_ROOM` lookup that `MeetReservationService::calendarAttendeeUsernames` uses, `:283`). iTIP delivery puts a copy of the event in each invitee's calendar, all with one `UID`, so the `uid` is kept when every match shares one; no single distinct `uid`: no `uid`, so an attendee off the roster gets the neutral line (Decision 2); actor matched by display name |
| `docs.shared` | `nodeId` from the share in `tag` (`docs.shared:<shareId>`), whose row holds the current path; that path is virtual (`DriveSharePathScope::normalize`, leading slash) and is converted with `StoragePaths::virtualToStorageKey` before `liveByKey`; else from `data.path`, converted the same way (below); sharer: the share on that node for this reader, else matched by display name |
| `docs.thread_activity` | `nodeId` from `navigate` when it holds `id=` (`/docs?id=…`); else from `data.path` via `StoragePaths::virtualToStorageKey`; `threadId` and `messageId` are on `data`; actor from the message author |
| `docs.mentioned`, `sheets.mentioned`, `tasks.mentioned` | `tag` holds the thread or task id, not a message id (`ThreadMentionedNotify.php:37`). The entry is the newest one in that thread that names the reader and whose author is the stored actor. The stored actor is a display name and the entry's author a username (`X-WGW-AUTHOR`), so the match compares the author's display name (or the username, when that is what was stored) with `data.actor`: for docs and sheets a comment names the reader when `DocsThreadActivityNotify::mentionUsernamesFromBody` finds them in its body (docs comments store no mentions); for tasks, `mentionsOf` on the entry. No `created_at` bound: mention rows supersede and keep their first `created_at`, so the row shows the newest mention. While the row still holds its snippet, an entry naming the reader whose trimmed body starts with it wins, even when the actor does not match. None found: neutral line. `nodeId` for docs and sheets from `navigate`'s `id=`, else `data.path` via `StoragePaths::virtualToStorageKey`; actor from the entry author |
| `tasks.assigned`, `tasks.status_changed` | `taskId` (and `taskListId`) are on `data`; actor matched by display name |
| `calendar.alert_due`, `tasks.alert_due` | `uid` from `tag` (preferred; `dedupe_key` carries a `<principal>:` prefix, `NotifyListener.php:237`, dropped first when it is used), which reads `<domain>.alert_due:<uid>:<Ymd\THis\Z>:<alarmIndex>` (`AlertDueScheduler.php:243`). A uid can hold colons (`urn:uuid:…`), so it is what remains after stripping the prefix `<domain>.alert_due:` and the suffix `:<Ymd\THis\Z>:<alarmIndex>`, never a split on `:`. `navigate` (`/calendar`, `/tasks`) holds no uid. `start` and `end` stay |
| `calendar.invite` | `uid` from `navigate`'s `invite=` query (URL-decoded: `CalendarInviteNotify.php:25` writes it with `rawurlencode`), else from `tag` (`calendar.invite:<uid>`) by stripping that prefix, never a split on `:` (uids may be `urn:uuid:…`); organizer from the event's `ORGANIZER` (a mailto address), mapped to a username with `CalendarPrincipalAddresses` |
| `calendar.rsvp` | `uid` is on `data`. The attendee comes from `tag`, `calendar.rsvp:<uid>:<attendee>` (`CalendarRsvpNotify.php:99`): strip the prefix `calendar.rsvp:` and the stored `uid` plus the colon after it, never a split on `:` (uids may be `urn:uuid:…`); for an external reply that suffix is the email (`ImipReplyIngest.php:392`). Only when `tag` does not have that shape: the attendee on the organizer's event whose `CN` or address matches the stored actor and whose `PARTSTAT` matches `participationStatus`. No single attendee: neutral line |
| `calendar.shared`, `notes.shared`, `tasks.list_shared` | the api ids are on `data`. They are the owner's mapped ids (`apiIdForInstance`, `CalendarRepository.php:368`): not unique across users (every user has `default`) and not always the instance uri (a Team collection stores `group-<slug>`). So D starts from the recipient's inbound sharee instances (`CalendarShareInvites::isSharee`): for each, the `ACCESS_SHAREDOWNER` instance with the same `calendarid`, of the same collection kind as the row (a calendar, notebook or task-list instance, so a notebook share never matches a calendar key); the actor's display-name match only narrows candidates and is never required, since a Team collection's owner instance sits on the group principal, not on the member who shared it; and today's api id of that owner instance (`apiIdForInstance` on the calendar, notebook or task-list repository). `internalCalendarId` is the one `calendarid` whose api id equals the stored key; none or more than one: neutral line (Decision 2). The recipient's own collections never match, because only sharee instances are considered; actor matched by display name |
| `security.app_password_needed` | left as it is: its `title`/`body` are system text with a date, not user text, and `data` is empty. Only new rows store `deadline` |

- Node ids from `data.path` are the last resort: a rename moves `JmapFileNode.storage_key` and `DriveShare.path` but not the stored path, so the id in `navigate` (and for `docs.shared` the share in `tag`) is tried first, for docs and sheets mentions too.
- When `data.path` is used: the stored path has a leading slash (`/users/bob/shared.md`) and the index keys do not, so the lookup converts it with `StoragePaths::virtualToStorageKey` (the normalized path without its leading slash). It must include folders: `docs.shared` also fires for a folder, and `liveFileNodeIdsByKey` keeps files only (`is_dir` false). Chunk D adds a batch lookup over files and folders with the same semantics as `liveByKey`.
- The migration is one-way: `down()` cannot restore the text and says so (see the review finding of 2026-10-13 in `.agents/review-findings.md`).
- At most 90 days of rows exist (`NotificationRetention::KEEP_DAYS`).

### 7. Sweeps

- `NotificationAccessSweep` matches on `data->path` today: the revoked root itself or a child (`NotificationAccessSweep.php:40`). A revoke is often of the file or folder itself (`DriveShareRevoker.php:54`, `DriveShareService.php:252`). With no path stored, it selects the node at the revoked path and its descendants (`FileNodeIndexService::liveSelfAndDescendants`) and deletes rows whose `data->nodeId` is in that set and whose reader fails `mayView`. Until chunk D has rewritten the old rows it keeps today's `data->path` match as well: old rows still carry `path` and their text, and are served from them without a read-time check, so a revoke must still delete them. Chunk D removes the path match. Read-time checks already hide such rows; the sweep keeps deleting them, as Epic #2840 asks.
- `NotificationTeamSweep` and `NotificationRetention` are unchanged.

### 8. Contract and docs

- OpenAPI: the `Notification.data` shape stays `object | null` with free keys. Its description changes to say `data` is built at read time and is null when the source is gone or hidden. No generated type changes.
- `docs/architecture/suite-notify.md` recommends "Format-at-edge facts on the row so push-only send can format without re-reading producers" (line 152). This spec reverses that: a push-only send in the future resolves at send time like push does now. Update that row and the Storage section.

### 9. Language

- Titles are English in PHP and in the client; there is no translation layer for notifications. Building text at read time is what a later translation needs (the reader's language is known then), but this spec adds none.

## Edge cases

- Source edited after the notification (chat message, comment, task title, event summary, file rename): the bell shows the current text. This is the issue's direction ("from the source as it is then").
- Source deleted: neutral line. Chat tombstone, file in trash (`deleted_at`), task or event deleted, calendar unshared. A deleted thread entry on a subject the reader can still open (a task comment) keeps the line about the subject, without the entry's text: the subject is still there, only the words are gone.
- Recipient removed from a chat, a Team, a file share, a task list or a calendar: neutral line until a sweep (Team, file) or retention deletes the row.
- Superseded rows (`docs.thread_activity`, mentions, invites, RSVP, task notices): the supersede stores the newest `messageId`/`entryId`, so the row shows the latest comment, as today.
- Recurring events: `alert_due` and `rsvp` keep the occurrence `start`; the summary comes from the occurrence override when it has one, else the master.
- Actor account deleted or renamed: the display name lookup falls back to the username, then "Someone", as the formatters already do.
- External RSVP: the name comes from the attendee's `CN` on the organizer's event; when absent, the email address (which is stored as the reference). Two wording changes follow from Decision 4 (no name from outside is stored on the row) and are accepted: today the label is the `CN` on the reply's `ATTENDEE`, else the mail's From display name (`ImipReplyIngest.php:376`, `:377`). Sabre's reply processing keeps the organizer's existing `CN` on the event, so (1) when the guest's client sends a different `CN`, the bell now shows the one on the event, and (2) when there is no `CN` at all, it shows the email instead of the From name. Both affect external guests only; storing the reply's label would keep today's text but put a name from an email back on the row, which Decision 4 rules out.
- Local RSVP: the name is the attendee's account display name, as today, whatever the event's `CN` says.
- Someone from outside: same resolution; `path` is still removed before the response and the push.
- A live doc the file index has not seen yet when someone comments on it or shares it: the producer indexes it first (section 3), so the row has a node id and shows the same text as today. No neutral line while the doc exists.
- An open bell does not refresh when a source is edited or deleted, because the inbox marker does not move. The next fetch shows the new state.
- An older client or service worker: the payload shape is unchanged, so it works.

## Decisions

The first five were decided by the product lead on 2026-12-24, each as recommended; the sixth by the product owner on 2026-12-26.


1. **Neutral line wording.** Decided: the kind's existing generic title from `NotifyListener::defaultTitle` ("New chat message", "Calendar invitation", "A document was shared with you"), no body, no actor, no place. It is what an older build would show too.
   - **Notifications keep their content.** The neutral line is only the fallback. Normally the bell and web push show the same rich text as today ("Anna in #marketing: can you look at the quote?"). The text is now built from the source at read or send time instead of being stored on the row.
   - **When the neutral line shows.** Only when the source is gone (the message or task was deleted) or the recipient may no longer see it (removed from the channel, share revoked). Today the bell keeps showing the old text in both cases, for up to 90 days.
   - **Later, with the E2EE vault.** When the server can no longer read a source, it can no longer word the notification either; the app then decrypts and words it on the device. The row already holds only references, so that later step needs no change to how rows are stored. It belongs to the vault milestone, not to this spec.
2. **Existing rows.** Decided: rewrite them to references in place, one-way; rows whose reference cannot be recovered show the neutral line. Rejected: deleting them all (people lose their bell history) and letting 90-day retention age them out (leaves text at rest for up to 90 days).
3. **Non-text facts.** Event `start`/`end`, task status, access level, attachment counts and the external attendee's email address stay stored. Decided: keep them; they are not user-written and the device needs dates to word times in its own zone. Epic #3030 can revisit them for encryption.
4. **Display names.** Decided: resolve at read time and store only usernames. A display name is user-entered, and the external CN is text from an email.
5. **Rows the recipient can no longer see.** Decided: show the neutral line, not hide the row, so the unread count and ack stay simple and nothing reveals whether the source still exists. Sweeps and retention still delete such rows.
6. **Reminder titles only from owned collections** (decided by the product owner on 2026-12-26; decision 20 on #3034). A reminder's title comes only from a calendar or list the recipient owns, where `AlertDueScheduler` found it. A former owner who can still read the calendar sees the neutral "Calendar reminder" or "Task reminder" line. Rejected: lookup in any calendar the recipient can reach.

## Notes on the issue text

- `event_id` does not point at the source. It is a fresh ULID per in-process event (`WorkspaceEvent.php:55`), or the alert's dedupe key; no event store keeps it. The event `target`, which does name the source, is not stored. Only `navigate`, `tag` and `dedupe_key` carry ids today, and not for every kind.
- Several kinds store no usable reference today: `chat.message_posted` has the message id only inside `tag`; `docs|sheets.mentioned` and `tasks.mentioned` store no comment id; `calendar.invite` and `alert_due` keep the uid only inside `navigate`/`tag`/`dedupe_key`; `docs.shared` has no node id; most kinds store the actor only as a display name.
- Web Push does not only build text at send time: it also ships the `data` facts, and the service worker words the OS notification from them. Push therefore needs resolved facts, not only resolved text.
- The client, not the server, words the bell row whenever `data` is present. "Same text as today" therefore means "same `data` keys at read time".
- `title`/`body` columns are already ignored on read when `data` is present; the copy that matters is in `data`.
- `navigate` can hold a file path (`/docs?file=<path>`) when no node id is known, which is a second copy of folder and file names.
- `suite-notify.md` (line 152) recommends keeping formatted facts on the row; this issue reverses that.
- `NotificationAccessSweep` depends on the stored path.
- The issue counts "about 12" kinds: there are 12 `*Notify` classes (11 in `app/Services/Notify`, plus `ChatMessagePostedNotify` in `app/Services/Chat`) covering 17 allow-listed actions, plus `security.app_password_needed`, which has no class and stores system text in `title`/`body`.
