Source: ad-hoc

# Mail UI (Storybook-only front end)

## Goal

Add a `mail-core` app package: a complete, interactive mail client front end that runs only in Storybook with mock data and in-memory operations. It uses the suite's Collection shell (sidebar, thread list, thread detail), so it can be wired to JMAP later without redesigning the screens.

## Non-goals

- No JMAP client, no `*-api-source`, no `use*API`, no Dexie or outbox, no route, no app-rail entry, no API changes.
- No real-time co-editing of drafts yet. The compose form leaves room for a presence slot; the collab wiring follows with the JMAP work.
- No rich-text editor in compose (plain text with a quote block). The shared text editor can replace the body field later.
- No S/MIME, PGP, rules, or import/export screens.

## Affected packages

- packages/apps (`mail-core`, `lib/models/mail-types.ts`, `lib/api/mock/mail-*.ts`)
- .agents/specs

## Technical constraints

- Collection shell: `WorkspaceApp` with `list` and `detail` render props, as in Notes ([workspace-shells.md](../../../packages/apps/docs/workspace-shells.md)).
- Pipeline: `operations` → `useMailController` → slices → panes. Panes never import `@/lib/api/wgw`. Every `operations` member is optional ([apps-ui/components.md](../../skills/apps-ui/components.md)).
- Data is JMAP-shaped: an account owns mailboxes (with a `role`), a thread holds emails, and `unread` / `starred` map to the `$seen` and `$flagged` keywords. Tags are JMAP keywords (see Decisions in plan.md).
- Accounts: a person has one personal account and one per Team that has an inbox. The sidebar groups mailboxes per account and offers the unified views "All inboxes", "Starred" and "Snoozed".
- Reuse `ListItem` (`metaPosition="above"`), `WorkspaceList`, `ActionBar`, `FloatingActionBar`, `MultiSelectionView`, `ViewHeader`, `AppSidebar`, `SidebarSection`, `Dialog`, `DropdownMenu`, `UserAvatar`, `Tag`. No product-prefixed clones.
- Every export has a mock-tier story under `Features/Mail/…` ([storybook](../../skills/storybook/SKILL.md)). No story imports `@/lib/api/wgw`.
- No counted source file over 800 lines.

## Edge cases

- Thread with one message, thread with many messages (older ones collapsed), thread with a draft.
- Mailbox empty, search without results, list loading.
- Reply to a message that has Cc recipients (reply all), forward with attachments.
- Snooze of a thread that is open; archive or delete of the open thread (detail clears).
- Trash: delete is permanent and asks for confirmation; elsewhere delete moves to Trash with Undo.
- Send later; undo after sending.
- Narrow screens: the detail opens as an overlay (shared behavior of `WorkspaceApp`).
