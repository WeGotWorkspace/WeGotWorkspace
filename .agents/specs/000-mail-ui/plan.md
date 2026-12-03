# Mail UI (Storybook-only front end)

Derived from [spec.md](./spec.md).

## Goal

Ship the mail screens as `mail-core` with mock data, so the design can be judged in Storybook before JMAP wiring starts.

## Budget

Draws from the Mail milestone. Displaces nothing on the API side: there is no backend work in this plan.

## Non-goals

- Everything listed as a non-goal in the spec.

## What exists

- The Collection shell and its list, detail and mobile overlay. `path: packages/apps/src/workspace-app/src/workspace-app.tsx:1`
- A Mail-style list row (`metaPosition="above"`). `path: packages/apps/src/list-item/src/list-item.tsx:1`
- The shared list controller: selection, range select, keyboard, drag, undo queue. `path: packages/apps/src/hooks/use-workspace-list-controller.tsx:1`
- Notes as the reference for a Collection app. `path: packages/apps/src/notes-core/src/notes-workspace.tsx:1`

## Considered

- Split shell (`WorkspaceAppLayout`) — rejected: mail is "pick from a list, read beside it", the Collection rule in `workspace-shells.md`.
- A separate "Teams" mail app — rejected: one client with accounts (personal and Team) is what the product lead asked for.
- Rich-text compose on the shared TipTap editor now — rejected for this pass: it pulls `text-editor-core` into a second app package (an allowlist entry) before the compose design is settled.
- Threads as the only unit — chosen with a thread/message split: the list shows threads, the detail shows messages.

## Affected packages

- packages/apps

## Dependencies

Types and mock data → pure logic (search, views, snooze) → controller → list and sidebar → thread detail → compose → workspace and stories.

## Open decisions

None.

## Invariants

- Archive, delete, star, read state and tags change the thread, never a copy. A wrong change shows a thread in two mailboxes. Proof: `path: packages/apps/src/mail-core/src/mail-thread-utils.test.ts`.
- The unified views never list a thread twice. Proof: `path: packages/apps/src/mail-core/src/mail-views.test.ts`.
- Storybook runs with no API. Proof: `cmd: pnpm --dir packages/apps run storybook:coverage` (no new gaps).

## Chunks

### Chunk A: Model, mock data, pure logic

- **id:** `mail-ui-model`
- **Skill:** apps-ui
- **Inputs:** JMAP shape in the spec.
- **Done when:** types, seed, search parser, view filter, snooze helper and thread helpers have unit tests.
- **Verify with:** `pnpm --dir packages/apps exec vitest run --project unit src/mail-core`
- **Parallel with:** none

### Chunk B: Controller, list, sidebar

- **id:** `mail-ui-list`
- **Skill:** workspace
- **Done when:** the workspace lists threads per view, selects, multi-selects, searches, archives, deletes, stars, marks read, tags, moves and snoozes, each with Undo.
- **Verify with:** Storybook `Features/Mail`.
- **Parallel with:** none

### Chunk C: Thread detail and compose

- **id:** `mail-ui-thread`
- **Skill:** apps-ui
- **Done when:** the thread view expands and collapses messages; reply, reply all and forward open the inline composer; the compose dialog sends, saves a draft, discards and schedules.
- **Verify with:** Storybook `Features/Mail/Components`.
- **Parallel with:** none

## Test plan

- [ ] UI: mock-tier Storybook for every export, `play` on the core flows.
- [ ] Vitest for the pure logic.
- [ ] `pnpm test:apps-done-gate` before any push (nothing is pushed without the product lead's OK).

## Later (outside this plan)

- JMAP source (`mail-api-source`), Dexie cache and outbox, route and app-rail entry.
- Shared drafts with live co-editing and presence; Team inbox assignment and internal notes.
- Rules, signatures per identity in Settings, import and export.

## Decisions made while building (handover)

- **Tags, not labels.** Mail uses lowercase tags like Notes and Drive (`lib/tags/tag-rules.ts`): no colour, no stored entity, a sidebar "Tags" section, a `tag:` search operator. They look and edit like Notes and Drive: the shared `TagSidebarSection` chips in the sidebar and a `TagGroup` (chips, remove, Add tag with suggestions) under the conversation title. No tag icon in list rows (as in Notes and Drive); tagging several selected conversations at once is not offered yet. In JMAP they are keywords on the email; real mailbox moves stay "Move to…".
- **Threaded or not.** The list filter menu (List: Conversations / Single messages) and the Mail setting choose it. Single messages are rows with id `<threadId>~<messageId>`; every action resolves to the thread through `baseThreadId`.
- **Filters.** The shared filter button: Unread, Starred, With attachments.
- **Move.** "Move to…" reuses `CollectionMoveDialog` with a same-account mailbox picker.
- **HTML mail.** Shown in a sandboxed iframe (`srcdoc`, no `allow-scripts`) with a CSP, `base target=_blank`, `no-referrer`, and remote images off by default (setting: never / ask / always). Tested with hostile markup in `HTML frame` stories. Optional extra layer later: server-side sanitising or DOMPurify; the Sanitizer API is a possible alternative once it is widely available.
- **Signatures.** Per account, in Settings; added to new messages and, optionally, replies and forwards. A JMAP Identity maps to this later.
- **Preferences** (`lib/mail-prefs.ts`) are per device (localStorage). `SettingsMailPane` exists with a story but is **not registered** in `register-builtin-settings.tsx` yet; do that when Mail gets a route.
- **Not a WorkspaceAppId yet.** No route, rail entry or PWA. The icon is registered as a future icon (`WORKSPACE_FUTURE_APP_ICON_IDS`).
- **Undo send** uses the global queue delay; there is no Mail-specific setting.
- **Large mailboxes.** The list uses the shared virtualized `WorkspaceList`; the `HugeInbox` story renders 20,000 conversations.

- **Co-writing a Team draft (Yjs, live carets), all reuse.** A draft in a Team mailbox is a live room in the *text-fields* shape Tasks uses: subject = `note-title`, text = `plain-body`, both `Y.Text`, carets in awareness. One shared `CollabTextarea` (`note-detail-view`, also used by `TaskDescriptionField` now) binds a textarea to a field with other people's carets; Mail uses it for the subject and the text, and shows who is in with `CollabSessionPresence`. `MailAPIOperations.openDraftRoom` hands the compose a `MailDraftRoom` (`ydoc`, `awareness`, `user`); `useMailDraftRoomSync` projects the document back onto the draft so autosave, Send and the Drafts list see the same words. The story room (`mail-story-room.ts`) is in memory with a scripted colleague. Mail may now import `text-editor-core` (allowlist entry).

- **Folders are nested (JMAP `Mailbox.parentId`).** System mailboxes carry a `role`; your own folders have `role: null` and can sit anywhere except inside Drafts, Spam or Trash. Mail cannot be moved into Drafts.
- **Move dialog is a folder browser like Drive's.** Path bar, folders of the current level, open a folder to go in (double-click, Enter, chevron), Alt+Up goes up, *New folder* makes a folder where you are and selects it. It shares `DestinationPickerFrame`, `PathBreadcrumb` and the new-folder row (lifted into `destination-picker`) with Drive. It only shows the account the conversations are in.
- **Folder creation is optimistic.** The folder appears at once; a refused `createMailbox` removes it again and shows an error toast.

## Future work

- Real draft rooms: `openDraftRoom` joins the collab server with `useDocsCollab` and the text-fields wire (see `TaskTextSession`), incl. save to the Drafts mailbox and the external-write prompt.
- Rich text in the body (Docs editor, format `text` today is plain) if Mail ever sends HTML.
- A JMAP source (Email/query, Email/changes, Mailbox/set) behind `MailUIOperations`; paging for the list.
- Register the settings pane, the route and the app rail entry.
- Attachment upload/download through Drive.
