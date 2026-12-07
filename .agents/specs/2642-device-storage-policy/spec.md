Source: #2642 (body-hash: 1ff4b620)
Goal: WeGotWorkspace/Product#173

# Per-device, per-app storage policy

Technical translation of Epic #2642. Not a copy of its body or checklist.

## Goal

Every write of synced user data to the device (Dexie mirrors, the outbox, y-indexeddb collab rooms, service worker caches, push) goes through one policy. The policy answers per app and per device: keep everything (`full`), keep recent and opened items (`lean`), or keep nothing (`off`). A device profile (`own` or `shared`) sets the defaults. A first-sign-in question sets the profile before anything is stored.

## Non-goals

- Encryption of data at rest.
- Settings and Admin (online only).
- Per-file or per-folder storage choices; Drive keep-offline controls stay.
- The Mail budget itself; Mail defines it later on this policy.
- Syncing the setting between devices or storing it on the server.
- UI preferences (theme, view mode, sort). They are not synced user data and stay in localStorage.

## Affected packages

- packages/apps

## Technical constraints

- **One gate.** `storagePolicy(app)` is the only read path. No app reads the storage key itself. Same rule as shared-by-default: the logic lives in `src/lib`, apps only declare their app id and budget.
- **Per browser profile.** The setting lives in localStorage on the device. It must be readable before the first Dexie open, so it cannot live inside an account database.
- **Budget is an object per app.** `lean` needs app-specific limits (Mail: recent days, body size; Drive: file size; Chat: recent messages). The policy stores the numbers, the app defines the shape.
- **Migration.** The existing `wgw.offline.deviceContentSettings` key is read once and mapped: `contentSyncEnabled: false` becomes Drive and Docs `lean` with no body sync; `maxFileSizeBytes` moves into the Drive and Docs budget. The old key is then removed.
- **Memory adapters keep the interface.** Off mode swaps the storage backend behind the existing mirror-cache, outbox and collab persistence interfaces. Call sites do not branch on the mode.
- **Write path stays honest.** In `off`, a failed write when offline surfaces as "not saved until online". It never silently drops the change.
- **Logout.** The wipe is split per domain. Sign-out on a shared profile calls all of them without a prompt. On an own profile it keeps today's prompt with the unsent-change count.
- **Cross-tab.** Mode changes broadcast over the existing cross-tab topic so a second tab switches adapters and drops its open databases.
- **Service worker.** Shared profile registers the shell-only cache strategy. No push subscription is created.
- **Client transport.** No new API. This is client-only.

## Edge cases

- Lowering a mode while an outbox row is unsent: the confirm shows the count; confirming discards those rows, as logout does today.
- Lowering a mode with a second tab open on that app: the tab reloads its data from the network, with no stale mirror reads.
- Raising from `off` to `full` while offline: the setting is saved, sync starts on the next connection.
- Browser blocks IndexedDB (private window): the policy falls back to `off` for every app and shows that once.
- Existing devices after the update: they keep today's behavior (profile `own`, all apps `full`) and are asked the profile question once at the next sign-in. Nothing is wiped by the migration.
- A collab document open in `off` while the signaling peer disconnects: the in-memory Y.Doc keeps the edits and warns on tab close.
- A device that signs in with a second account: the policy is per device, not per account, and applies to both.
