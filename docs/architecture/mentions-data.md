# Mentions as data: how to start the dashboard UI

Epic #2525 (live architecture), issue #2591. This is the **data layer only**: where mentions come from and the one hook a UI reads. There is no home dashboard, no list dot and no sidebar item yet (open question 17 in [the spec](../../.agents/specs/2525-live-architecture/spec.md)).

## What exists

A mention is a row in the notification inbox whose action is `mentioned`. No new poll, no new push type, no new source: new rows arrive on the `Notification` doorbell the inbox already runs on ([notifications.md](notifications.md)), so a mention shows as soon as the bell does.

| App         | Producer                                                                 | Row `domain.action` | Subject label (`data.summary`) |
| ----------- | ------------------------------------------------------------------------ | ------------------- | ------------------------------ |
| Docs        | comment or reply in a Doc (`DocsThreadEventEmitter`)                     | `docs.mentioned`    | file name                      |
| Sheets      | same code path; a `.ycsv`/`.csv` file is a spreadsheet                   | `sheets.mentioned`  | file name                      |
| Tasks       | comment on a task (`ThreadNotifier`, from the shared `ThreadRepository`) | `tasks.mentioned`   | task title                     |
| Chat (Meet) | already there (`ChatMentionedNotify`)                                    | `chat.mentioned`    | `data.channelName`             |

Server rules, all tested:

- **Only people who can read the item get a row.** Docs/Sheets: `DriveShareAuthorizer::mayView`; Tasks: the list audience (Teams are the access rule). Someone who cannot read it gets nothing, not even a general `thread_activity` row (this also closed an old leak: a mentioned non-reader used to get a notice with the file name).
- **One row per person per thread** (per task for Tasks), updated in place and marked unread again by a newer mention (`supersede`). A busy thread cannot spam.
- A mentioned person gets the mention row **instead of** the general activity row for that comment.
- Never the author. At most 20 people are notified by one comment.

## The hook

```ts
import { useMentions } from "@/notifications-core/src";

const { mentions, unreadCount, unreadByApp, markRead, markAllRead, open } =
  useMentions({ app: "docs" });
```

- `useMentions()` is every app; `useMentions({ app })` narrows `mentions` and `unreadCount` to `"docs" | "sheets" | "tasks" | "meet"`. `unreadByApp` always covers all four apps (0 when none), for a dashboard that shows them side by side.
- `Mention`: `id`, `app`, `actor`, `subject`, `snippet`, `title` (plain "Alice mentioned you on plan.md"), `navigate`, `projectId`, `createdAt`, `unread`. Newest first.
- `markRead(id)` / `markAllRead()` update the tray at once and then tell the server (the inbox's own `markReadWhere`); `open(id)` marks read and navigates like a tray click.
- Without an inbox (signed out, a story with no provider) everything is empty.
- Pure parts, without React: `selectMentions(items, { app, unreadOnly })`, `unreadMentionsByApp(mentions)` in `notifications-core/src/mentions.ts`.

### Storybook and tests

`MENTION_FIXTURE_ITEMS` (`notifications-core/src/mentions.fixtures.ts`) are rows in the shape the server writes: one per app, one already read, one non-mention. Provide them with `NotificationsInboxValueProvider`:

```tsx
<NotificationsInboxValueProvider
  value={{ ...stubInbox, items: MENTION_FIXTURE_ITEMS }}
>
  <Dashboard />
</NotificationsInboxValueProvider>
```

`use-mentions.test.tsx` shows a complete stub value.

## What this does not decide

- Where mentions appear per app (a dot in lists or a sidebar item): question 17. `useMentions({ app })` is what either would call.
- `ThreadEntry` stays for open threads (hybrid, question 2).
- Notice preferences (mute per app) are not built; a row follows the existing inbox rules.

## Touch points (target: about 6)

For "mentions for another app", on top of the shared pieces built here:

| Where     | Touch                                                                                       |
| --------- | ------------------------------------------------------------------------------------------- |
| Server    | the app's thread subject type: `notificationActions` + `notificationFacts` (2)              |
| Server    | allow-list entry in `NotifyListener` (1)                                                    |
| Server    | copy arm in `NotificationCopyFormatter` (1)                                                 |
| Client    | copy case in `format-notification-copy.ts` (1)                                              |
| Client    | domain → app in `notification-inbox-row-meta.ts` (if the app is new) and `MENTION_APPS` (1) |
| **Total** | **about 6**, with **no** new live source, poll, push type, seat key, cache or e2e           |

This chunk itself added the shared pieces once: `ThreadNotifier` and the two `ThreadSubjectType` methods, `ThreadMentionedNotify` copy, the Docs/Sheets split in `DocsThreadEventEmitter`, and `useMentions`. Against the roughly 20 touch points of a new live app today (spec section 2.3) the mentions view needs 0 server and 0 poll changes; the rows above are the notification copy, not the live contract.
