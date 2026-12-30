# Notifications and live updates

One architecture for everything that is news to a user: data that changed under an open app, and events that deserve their attention. Status: **proposal, not built**. Epic: #1659 (Goals WeGotWorkspace/Product#149 and WeGotWorkspace/Product#150). Spec, plan and chunks: [.agents/specs/1659-live-updates/](../../.agents/specs/1659-live-updates/).

It builds on the Web Push decisions of Epic #1600: a window acks a notification only while it is visible or in a Meet call (#1605), and hidden windows show nothing themselves, so Web Push is the only OS notification path.

Detail lives in two companion docs:

- [jmap-push.md](jmap-push.md): per-user state, the JMAP event source, the push hub and its transports.
- [suite-notify.md](suite-notify.md): the server pipeline for active news (inbox rows, local-ack, Web Push).
- [mentions-data.md](mentions-data.md): mentions as inbox rows (`docs|sheets|tasks|chat.mentioned`) and the `useMentions` hook.

---

## Rules

1. **One collection point.** All news is collected on the server, at the moment of the write, whatever the entry point: the app, MCP, or an external DAV client.
2. **Silent news** keeps open screens current without telling anyone: a new file in the open Drive folder, a tag removed from the open note, a new message in the open chat thread.
3. **Active news** asks for attention: a peer starts a meeting while I am in another app, a peer comments on my Doc.
4. **Every active item is in the notification popover** (the inbox).
5. **App open:** active news also shows as an in-app toast, in one tab only.
6. **App closed:** active news goes out as Web Push; urgent news, such as a meeting starting, goes out at once.
7. **The server is the truth; the event source always runs.** It is the safety net for every peer the mesh cannot reach and for changes from outside the suite.
8. **WebRTC is the fastest messenger, not the source.** After a write, the writer sends a content-free "check now" over the mesh, only to peers who share a collection with them. Whatever arrives first, mesh or event source, sets the client moving. Content and rights always come from the server.
9. **One exception, by rule: a preview.** A transport may carry content only for a small, ACL-checked item that the server confirms afterwards. Today that is only a Meet chat message.
10. **The server decides what is active and who sees what.** One allow-list, server-side rights.
11. **One receiver per browser.** A hub in the leader tab receives, de-duplicates and fans out, so one item never makes two toasts.

Later: per-event preferences (inbox on or off, push on or off), already designed in [suite-notify.md](suite-notify.md#future-per-event-delivery-preferences).

## Two kinds of news, one source

```text
             write: app (REST / JMAP), MCP, external DAV client
                                 │
                        SERVER (source of truth)
          ┌──────────────────────┴───────────────────────┐
  silent: change counters                        active: inbox row
  Sabre synctoken / calendarchanges /            EventDispatch → NotifyListener
  addressbookchanges, Drive change_seq           (allow-list, recipients, dedupe)
          │                                              │
  per-user JMAP state per type                    per-user "Notification" state
          └──────────────────────┬───────────────────────┘
                     JMAP event source (always)          Web Push (no client running)
                                 │
        mesh "check now" ───────►│◄─────── (earlier, when a mesh exists)
                                 │
                       PUSH HUB (one per browser)
        ┌───────────────┬────────┴─────────┬─────────────────────┐
  silent: the app   active: popover    active: toast in       chat preview
  syncs via         (inbox list)       the visible tab;       (rule 9)
  /changes                             Web Push when
                                       every tab is hidden
```

|                 | Silent                                                                                                                                      | Active                                                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| What creates it | any write; the data's own change counter moves                                                                                              | a write or a schedule that `NotifyListener` allow-lists (`meet.started`, `docs.thread_activity`, `calendar.invite`, `tasks.assigned`, …)         |
| Stored as       | nothing new: the per-user JMAP `state` is derived                                                                                           | a `notifications` row per recipient, holding references to its source for kinds with a `NotificationSource`; other kinds still store copied text |
| Who receives it | everyone whose state changes, i.e. who can read the collection                                                                              | recipients chosen by the producer, never the actor                                                                                               |
| Push type       | `Note`, `Notebook`, `CalendarEvent`, `Calendar`, `ContactCard`, `AddressBook`, `FileNode`, `ChatMessage`, `ChatChannel`, `Task`, `TaskList` | `Notification` (new)                                                                                                                             |
| Client action   | the app runs its `/changes` sync if it shows that type                                                                                      | fetch the inbox, local-ack, popover, toast or OS notification                                                                                    |

Silent news needs no curation: every change to data the user can read moves their state. Active news is curated: only allow-listed `domain.action` pairs create inbox rows, as today.

For kinds with a `NotificationSource` (chat, Meet, reminders, task notices and mentions, collection shares), an inbox row points at its source (ids, usernames, dates) and keeps none of its words (#3034, [spec](../../.agents/specs/3034-notification-references/spec.md)). The bell, the toast and Web Push word it when the row is read or sent, from the source as the recipient may see it then; a source that is gone or no longer readable shows the kind's neutral line. Docs, Sheets, calendar invite, RSVP and security rows still store copied text until they get a source. Detail: [suite-notify.md](suite-notify.md#rows-point-at-their-source).

## Delivery by situation

| Situation                     | Silent                             | Active                                                                        |
| ----------------------------- | ---------------------------------- | ----------------------------------------------------------------------------- |
| A tab is visible              | the app syncs                      | popover + in-app toast in one tab                                             |
| App running, every tab hidden | the app syncs (slower cadence)     | popover; nothing is acked, so the OS notification arrives as Web Push (#1605) |
| No tab and no PWA running     | nothing; the app syncs when opened | Web Push (VAPID): urgent news at once, other news after the local-ack grace   |

Latency on shared hosting:

| Path                                                                                                | Typical                                                                                                                 |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Writer is a WGW tab sharing a collection with you, mesh linked                                      | about 0.2–0.4 s (mesh "check now" → event source → fetch)                                                               |
| Writer is outside the mesh or outside the suite (a DAV client, your other device), your mesh linked | within the event-source interval: 15 s on `shared` once every colleague in your rooms is linked (#2984), else about 5 s |
| Same, your mesh not linked (WebRTC blocked, room full)                                              | within the event-source `retry`, about 3 s                                                                              |
| Web Push, urgent news (meeting started), app closed                                                 | a few seconds: sent right after the write's response                                                                    |
| Web Push, other active news, app closed                                                             | 20–80 s (20 s local-ack grace, then up to one 60 s cron tick)                                                           |

### Urgent active news

"A peer starts a meeting" is worthless after 80 seconds. So `meet.started`, and for now only that action, skips the local-ack grace: the server sends its Web Push right after the response of the write that caused it (a Laravel `afterResponse` callback; with PHP-FPM the browser already has its answer), not on the next cron tick. Calendar alerts have their own alarm path and are known in advance; a chat mention that arrives 40 s later is not broken. Every extra urgent action would be another after-response send on the same workers.

An after-response send still holds a PHP-FPM worker until it finishes, and each subscription is a TLS round trip to a push service. So the send is bounded:

- all subscriptions are sent in parallel (curl multi), with a hard total timeout of 1.5 s;
- at most 20 subscriptions per event go out after the response; any beyond that, and any that did not finish within the timeout, stay due for the next cron sweep;
- delivery status is kept per subscription, not per notification: a `vapid` row in `notification_deliveries` with the subscription's endpoint hash, so the sweep only sends to devices that are still open and never repeats one that already got it;
- the cutoff of 20 is measured: about 0.2 s of worker time per meeting start, while 40 subscriptions double it and stretch the tail ([realtime-capacity.md](../realtime-capacity.md#urgent-web-push-after-response-send)).

Built in #1670 (spec: [.agents/specs/1670-urgent-meet-push/](../../.agents/specs/1670-urgent-meet-push/)): `UrgentPushService`, deferred from `NotifyListener`; the urgent local row is due after a 5 s hold, counted from when the row is written, so the sweep does not race the send unless the join takes longer than that to answer.

That push reaches every device of the recipient, also one where the app is open. The service worker then checks `clients.matchAll()`: when a visible WGW window exists in that browser, it posts the item to every visible window (`wgw-notification-pushed`), whose inbox shows it at once, and shows no OS notification where the browser allows that (table below). The push payload carries the inbox id, so the window merges the item by id; the `Notification` state or the next poll confirms it afterwards, and the item never chimes twice. This works even while push to that tab is down or rate-limited. Where the browser does not allow it, you see the item in the window and an OS notification for the same meeting; we accept that duplicate. The local-ack keeps its job for other news: stopping a push to another device that an open client already showed. The in-app toast (#1669) hooks in where the posted item enters the inbox.

#### May the service worker skip the OS notification? (spike, #1670)

| Browser                                      | Skips with a visible window | Why (source)                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chromium (Chrome, Edge), desktop and Android | **Yes**                     | `PushMessagingNotificationManager::DidCountVisibleNotifications`: "Sites with a currently visible tab don't need to show notifications." It checks the active tab of every window (desktop, installed app windows included) or tab model (Android) for a visible page of the origin. Without one, a silent push spends site-engagement budget and Chrome eventually shows "This site has been updated in the background". |
| Firefox desktop                              | **Yes**                     | `PushService._updateQuota` / `PushRecord.getLastVisit`: while a tab of the origin is open, every push resets the quota (16), so a silent push costs nothing.                                                                                                                                                                                                                                                              |
| Firefox for Android                          | **No**                      | GeckoView reads the last visit from history instead of the open tabs, so each silent push uses up quota until the next visit; at zero Firefox drops the subscription.                                                                                                                                                                                                                                                     |
| Safari and every iOS browser (WebKit)        | **No**                      | No silent push. Since iOS 18.4 / macOS 15.5 the declarative payload (`web_push: 8030`) is shown as the fallback when the worker shows nothing; before that, a few pushes without a notification revoke the subscription.                                                                                                                                                                                                  |

The service worker reads the engine from its user agent (`push-delivery.ts`): `Chrome/`, `Chromium/` or `Edg/` → Chromium; `Firefox/` without `Android` → Firefox desktop; anything else shows the notification. A visible window means `WindowClient.visibilityState === "visible"`, which is the same page visibility Chromium checks. Chromium does not handle the declarative payload; if it ever does, re-check this table. Still to confirm on real devices: an installed Android app window (WebAPK) counts as a visible tab (push matrix #1608).

## Active news on the client

While push is down, the inbox polls every 15 s (`NOTIFICATIONS_INBOX_POLL_MS`) and re-fetches on a mesh `check-now`. Steps 2, 3 and 7 below are built (#1668, `notifications-core/src/use-notifications-inbox-push.ts`), and so are the toast, steps 4–6 (#1669, `notifications-core/src/use-notification-toasts.ts`), and `check-now` (#1662). In this design:

1. The server exposes a per-user `Notification` state in the event source: the principal's inbox marker, which every create, supersede, read, unread, dismiss and clear moves. It is also the state of the JMAP `Notification` type (see [JMAP](#jmap) below).
2. When the `Notification` state changes, one tab fetches the inbox once and fans the new rows out to every tab. That tab is the one that holds the push stream (`hub.leading`), which is visible whenever any tab is, so a paused background tab never delays the bell. The others skip the fetch and show the rows it shares on a `crossTabTopic` (`inbox-fan-out.ts`), tagged with the pushed state they answer. A tab confirms the push only once it has those rows: the stream tab after its fetch, another tab after the share for that state arrives. A failed fetch is shared as failed and not confirmed, and a tab that hears nothing within 10 s (`INBOX_SHARE_WAIT_MS`: the stream tab closed mid-fetch) does not confirm either, so the server sends the change again. A poll or visibility refresh that starts meanwhile does not cancel the push fetch. `Notification` states are the server's per-user inbox counter, so a share for an older state that arrives late is ignored (the stream tab claims its state before it fetches, so this also holds while its GET runs), and rows for a newer state also answer a wait for an older one.
3. **Local-ack** follows #1605: only a visible window, or one in a Meet call, acks a delivery, so VAPID skips it. Receiving through push instead of a poll makes that ack earlier, which only makes a duplicate Web Push less likely. A refresh sends every row not yet acked in one `Notification/localAck` (#1826), and the browser remembers the acked ids in `localStorage` (`wgw.offline.notifications.localAcked`, newest 500, wiped on sign-out; `local-acked-store.ts`), so a reload or another tab sends nothing for them, also a tab that takes over the event stream from the tab that acked them (#1834). Tabs flush one at a time under the Web Lock `wgw-notifications/local-ack` and re-read that list once they hold it, so two visible tabs never send the same rows. A failed batch is remembered for nothing and retried on the next refresh.
   **Rows for what you are looking at** (#2986): an open Meet channel or Docs file registers as a consumer with the inbox (`lib/notifications/notification-consumers.ts`, `use-notifications-mark-read-on-consume.ts`). A row it matches is read the moment it arrives: it never reaches the tray or the local-ack (a read row needs no push). Docs marks it read with `Notification/set`. Meet sends it with the channel's read marker instead: the `ChatChannel/set` update `readMarker` takes `notificationIds` and marks those rows of the caller read and local-acked (before 2026-12-28 this was `PUT /chat/channels/{id}/read-marker`, now deprecated). The post waits 750 ms (`READ_MARKER_COALESCE_MS`), so the marker for a new message and its inbox row go in one request; if the post fails, the rows fall back to the ack queue. `Notification/set` and `Notification/localAck` stay for the tray, "Mark all read", Docs and rows of other screens.
4. **One tab shows the toast:** the most recently focused visible tab, elected through the hub. Every tab reports its focus, visibility and current route to the hub. If no tab is visible, no tab shows anything itself and nothing is acked: the Web Push service worker is the only OS notification path (#1605).
   Each tab's `tab` message on the hub's `crossTabTopic` carries the time of its last window focus and its route (path plus query, reported by the shell on every navigation). `hub.frontTab()` takes the tabs that hold a visible lock (so a crashed tab never wins) and picks the one focused last; ties go to the lowest tab id, so every tab elects the same one. A tab that sees a new unread row asks the hub: if it is in front it toasts the row, if another tab is in front it leaves the row to that tab, and if no tab is visible the row gets no toast, then or later. A row created while the front tab was hidden gets no toast either when that tab only fetches it after the user comes back (a throttled or frozen background tab): Web Push alerted the user, so the row waits in the popover. The rule compares the row's `createdAt` (whole seconds) with the moment the tab became visible again, with 2 s of slack; a browser clock further ahead of the server can hide toasts for news that arrives in that gap.
   A tab answers another tab's first `tab` message with its own, so a tab that joins (for example one opened in the background) knows every tab's focus at once and elects the same front tab. The decision is kept per browser in `localStorage` (`wgw.offline.notifications.toastDecided`, newest 500), so a row toasts at most once, also when the front tab moves or a slower tab fetches the row later. Rows already unread when the app loads never toast.
5. The toast uses the existing toast primitive (`ui/sonner.tsx`, `AppToastCallout`) in a notification style. It names the app and the actor, acts on click through the item's `navigate`, and marks the row read on that click. It is `role="status"`, never takes focus, and follows reduced motion.
6. **No toast for what you are looking at.** If the item's `navigate` points at the screen the toast tab already shows (a comment on the Doc you have open), the item goes to the popover without a toast. The open app already shows the change. "Points at" means the same path (DM peers compared case-insensitively) and every query parameter of `navigate` present on the route with the same value; `/calendar` matches the Calendar start screen, not a week view under `/calendar/…`.
7. The 15 s poll is only the fallback while push is down, below the 20 s local-ack grace; then every tab polls. While push is connected no tab polls the inbox (#2287): the `Notification` state is the doorbell, and a fetch for it that fails leaves the state unconfirmed, so the hub offers it again. No timer runs while push is connected (#2582); a read ack that failed keeps retrying on its own backoff (the last delay repeats) until the server confirms it, and a pushed inbox fetch retries it too.

### JMAP

The web app reads and changes the inbox over JMAP only, under the vendor capability `urn:wgw:jmap:notifications`. The objects have the shape of the `Notification` schema in the OpenAPI contract.

| Method | What it does |
|---|---|
| `Notification/query` | The caller's rows, newest first (`sort` empty or `createdAt` descending). Filter `isUnread`. `total` is the unread count of the bell. |
| `Notification/get` | Rows by id; another user's id is `notFound`. The state is read before the rows. |
| `Notification/changes` | From the inbox change log (below). `maxChanges` is honoured, but one write of many rows ("Mark all read") is never split over two pages. |
| `Notification/queryChanges` | Every changed or destroyed id in `removed`, every created or changed id that still matches in `added`. |
| `Notification/set` | `update` of `readAt` only: any date-time marks the row read (the server keeps its own time and returns it, and acks the row's local delivery), `null` marks it unread. `destroy` dismisses the row on every device. `create` is `forbidden`. All reads of one call share one state change, and so do all unreads and all dismissals. |
| `Notification/localAck` | `{ ids }`, at most 100: a visible window or a Meet call showed these rows, so the VAPID sweep skips them. Ids that are not the caller's are skipped. Changes no state. |

The bell reads with one request: `Notification/query` (`isUnread`, limit 100, `calculateTotal`) and `Notification/get` on its `#ids`. The Activity list on Home leaves the filter out and adds a second `isUnread` query for the count.

**Change log.** The state is the per-principal inbox marker in `notification_markers`. Every write takes the next marker value as its sequence, in the same transaction as the rows: a created or changed row carries it in `notifications.modseq` (and `created_modseq`), a deleted row leaves a row in `notification_tombstones`. The model events of `Notification` do this per row; `NotificationChangeLog` does it for writes of many rows (the batched read, the Team and access sweeps, retention). Tombstones are pruned after 30 days with the retention run, which raises the principal's `pruned_marker`; a state below it, or ahead of the marker, is `cannotCalculateChanges`.

**Why `Notification` and not `TaskNotification`.** draft-ietf-jmap-tasks defines `TaskNotification` for changes to tasks: a task id, who changed it, and created/updated/destroyed with the changed properties. The inbox holds news of every app (a chat mention, a shared file, a meeting that started, an invitation), with its own facts per kind. Stretching the standard type to that would break it for standard clients, so `TaskNotification` stays the empty set it is and the inbox is a vendor type of its own.

**Why local-ack is a method of its own.** Whether a visible window showed a row is bookkeeping on the row's push delivery, not part of the `Notification` object: no client reads it, and it must not move the state, or every new row would wake every tab a second time. So it is not an update in `Notification/set`. It is still a JMAP method, so the inbox has one transport.

**REST.** `GET /notifications`, `POST /notifications/ack`, `POST /notifications/local-ack` and the per-id `ack` and `local-ack` are deprecated: every answer carries `Deprecation` (RFC 9745) and a `Link` to `/api/v1/jmap`. They stay until the sign-in probe, the disaster-recovery drill and the load test in the infrastructure repository use JMAP. The push subscription routes (`/notifications/push/*`) register a device and are not inbox sync; they stay.

### Measured (#1668)

Time from a notifying write (a DM to the user, sent over REST) to the row in the bell, push only, on a local dev install (Vite dev server, PHP built-in server, Chromium):

| Setup                                                       | DM sent → row shown                                     |
| ----------------------------------------------------------- | ------------------------------------------------------- |
| Two tabs, by hand, nine DMs                                 | 0.2–2.7 s, median 1.3 s                                 |
| `e2e/notifications-inbox-push.spec.ts`, two tabs, five runs | 2.4 s; 2.9 s after the stream tab reloads               |
| Same spec, one run by the review loop on a CI runner        | 2.6–3.0 s, the other tab within 30 ms of the stream tab |

Before #1668 the bell waited for its 15 s poll. Now the spread follows the stream's 3 s `retry`: the worst case is about one retry plus one request. The spec's numbers barely vary because it sends at the same point in that cycle. Each DM caused one inbox `GET` and one `local-ack` for the whole browser.

**With `check-now` (#1662):** `e2e/mesh-check-now.spec.ts`, two users in two browsers, the writer writing from their open tab at a random point in the retry cycle, four runs of three rounds, same local setup:

| Write → shown to the other user                 | Mesh up                    | Mesh blocked (push alone) |
| ----------------------------------------------- | -------------------------- | ------------------------- |
| DM → row in the bell                            | 0.12–0.23 s, median 0.14 s | 0.84–3.5 s, median 1.9 s  |
| Task on a shared list → in their open Tasks tab | 0.22–0.42 s, median 0.32 s | 0.21–2.9 s, median 1.4 s  |

With the mesh up, a change no longer waits for the next `retry`.

**Interval by mesh state (#1943):** `e2e/push-mesh-interval.spec.ts`, same setup, two runs of three rounds per case. A task added from the owner's open tab (in-suite) and a VTODO the owner PUTs over CalDAV (outside the suite) on a list shared with the other user, whose browser reconnects every 5 s with a held mesh link and every 3 s without one:

| Write → shown to the other user | Mesh up (5 s) | Mesh blocked (3 s) |
| ------------------------------- | ------------- | ------------------ |
| Task from the owner's open tab  | 0.24–0.33 s   | 1.1–3.4 s          |
| VTODO over CalDAV               | 0.5–5.1 s     | 1.6–3.7 s          |

The other user's event-source requests started 3.05 s apart, then 5.05 s apart once the link had held 30 s, and 3.05 s apart again right after the writer's side dropped the link.

**Local-ack grace:** stays at 20 s. While push is connected a visible tab acks within one reconnect interval plus a fetch: about 3 s without a mesh link, about 5 s with one, and about 16.5 s in the slow class on `shared` (#2984), still inside the grace ([jmap-push.md](jmap-push.md#interval-by-mesh-state)), and well under a second when the writer's `check-now` reaches it. So 10 s would do. But while push is down (rate-limited, `501`, offline) the ack waits for the 15 s poll, and the server cannot tell which case a browser is in, so a shorter grace would send phone pushes for news already on screen. Revisit once push uptime is measured: either poll faster while push is down, or give a shorter grace only to a user whose browser made an event-source request in the last few seconds.

## The mesh as messenger

The principal presence mesh already carries chat acceleration (`meet-core/src/meet-mesh-sot.ts`):

- `channel-message`, `-patch`, `-destroy`, `channel-reaction`: the message itself, sent only to the channel's readers, checked on arrival (sender is the author, sender and receiver are both readers), and confirmed by the server poll.
- `check-now`: no content; the receiver's push hub asks the server now (#1662). It replaced `channel-changed` and `notify-hint`.

Who receives a chat preview, and the chat `check-now` that follows it (`meet-core/src/meet-mesh-fanout-targets.ts`):

| Channel                                    | Receivers                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| DM                                         | the other person                                                                                       |
| Team channel, shared channel, meeting chat | the channel's `members`: the server roster (owner side plus sharees, Teams expanded), minus the writer |
| A cached row without `members`             | its explicit user grants in `shareWith`; nobody for a Team channel                                     |
| A channel the writer has not cached        | nobody                                                                                                 |

Never the presence rooms as a whole: each own Team has one (#1921), and it holds every online member of that Team, most of whom may not read the channel. Guests do not join presence rooms. A receiver drops a preview for a channel it does not hold, or whose cached roster lacks the sender or itself, before anything is stored. Unit tests pin this in `meet-mesh-fanout-targets.test.ts`; the live spec `meet-mesh-channel-roster` checks that a coworker who shares another Team (so the same presence room) but not the channel's Team gets no frame.

How `check-now` works:

- After any successful write, the writer sends `{ "v": 1, "kind": "check-now" }` to a targeted set of users, never to the whole workspace:
  - **active news:** a mutation that notifies other users returns the notified usernames, and the writer sends to exactly them (taken over from #1607);
  - **silent news:** the users it knows share the collection (`shareWith`, group members, channel roster).

  When the writer does not know, it sends nothing; the event source catches the change within its retry. The message has no content, but it does reveal that this user just wrote, so it never goes to peers without a shared collection.

- Writes that come from an active collab room (Yjs saves of a note or doc being edited together) send no check-now: the Yjs channel has delivered the content, and the event source catches the metadata within its retry.
- The receiving hub reconnects its event source at once. It allows at most one early reconnect per 2 s, so even a storm of writes costs each browser at most 30 extra requests a minute.
- Built (#1662): the writer's audience comes from `X-Wgw-Notified` (active news: the server names the users this request notified, filtered to names the writer may already see, `NotifiedAudience`, #2978) and from the cached `shareWith` user grants of the collection (silent news, `lib/offline/core/collection-check-now.ts`). Group grants, group collections and Drive have no member list on the client, so they nudge nobody. Meet chat sends its check-now to the same channel `members` as its previews (`meet-mesh-sot.ts`).
- The chat preview kinds stay as they are, under rule 9.

### Rule 9: when a transport may carry content

A preview is allowed only when all of these hold:

- the item is small and self-contained (a chat message, not a file listing);
- the sender sends it only to the users the server lists as readers of the collection, never to the presence room as a whole;
- the receiver checks the sender against the collection's ACL it already holds;
- the server confirms it: the preview only ever creates a new row, marked unconfirmed internally (never shown differently); a server write or a pull that lists the id clears the mark, and a completed pull that started after the preview and does not list the id removes the row (one bounded fallback pull per channel, no timer re-list; spec 5.3.1 of the live architecture);
- losing the preview loses nothing, because the event source delivers the same change.

Today only Meet chat qualifies. A new preview needs a line in this section first.

## Why the event source always runs

- The writer cannot know whom the mesh missed: a peer behind a strict firewall, a second device, the 33rd browser in a full presence room.
- Changes from outside the suite never touch the mesh.
- Rights: a payload over the mesh is filtered by the sender's view of the ACL, which can be stale. A state from the server is computed with the receiver's rights at that moment.
- Active news must become an inbox row anyway, for the popover and for the local-ack that stops a duplicate Web Push.

## What changes compared with today

| Today                                                                         | With this design                                                                             |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Notes, Contacts, Calendar poll every 10 s                                     | push; the poll stays as a slow fallback                                                      |
| Drive and Tasks never refresh while open                                      | push                                                                                         |
| Chat polls every 4 s next to its mesh acceleration                            | push plus mesh; the preview stays; the poll slows down                                       |
| Inbox polls every 15 s, plus `notify-hint`                                    | push (`Notification` type) plus mesh `check-now`                                             |
| Active news while the app is open: popover only (OS notification when hidden) | popover + in-app toast in the visible tab (#1669); Web Push when every tab is hidden (#1605) |
| Web Push when every client is closed: 20–80 s                                 | urgent news within seconds; other news unchanged                                             |

## Phasing

Phase 1 delivers everything above:

1. **Server:** JMAP event source with per-user states, including `Notification`, the Drive root markers and the inbox marker ([jmap-push.md](jmap-push.md)).
2. **Client core:** the push hub, the event-source reader, cross-tab fan-out, Web Locks leader, the mesh `check-now` transport, and toast-tab election.
3. **Apps:** Notes, Drive and Docs home, Calendar, Tasks, Contacts, Meet chat.
4. **Active news:** inbox on push, in-app toasts, urgent Web Push.
5. **Gaps:** collection rename and colour change move the state.

Later: per-event preferences, Docs threads, holding connections open on a separate worker pool.

## Open questions

1. **Event-source retry and fallback poll values:** measure with k6 first.
2. **Service worker per browser:** answered by the spike in #1670, see "May the service worker skip the OS notification?" above.

## Review history

The design went through three external reviews on 2026-10-26. The rejected alternatives and the decision per review point are in [.agents/specs/1659-live-updates/plan.md](../../.agents/specs/1659-live-updates/plan.md#considered).
