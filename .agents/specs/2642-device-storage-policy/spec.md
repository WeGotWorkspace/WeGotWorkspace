Source: #2642 (body-hash: 231dabf6)
Goal: WeGotWorkspace/Product#173

# Per-device, per-app storage policy

Technical translation of Epic #2642. Not a copy of its body or checklist.

## Goal

Every write of synced user data to the device (Dexie mirrors, the outbox, y-indexeddb collab rooms, service worker caches, push) goes through one policy. The policy answers per app and per device: keep everything (`full`), keep recent and opened items (`lean`), or keep nothing (`off`). A device profile (`own` or `shared`) sets the defaults. A first-sign-in question sets the profile before anything is stored.

**Product decision 2026-12-17.** The UI offers only the device choice. An `own` device keeps everything (every app `full`, with Drive keeping its maximum file size). A `shared` device keeps nothing (every app `off`). Per-app modes and `lean` stay in the engine, tested and reachable from code, but no screen exposes them, because too many options confuse users. What Mail keeps on an `own` device is open and is decided when Mail is built.

## Non-goals

- Encryption of data at rest.
- Settings and Admin (online only).
- Per-file or per-folder storage choices; Drive keep-offline controls stay.
- A per-app or `lean` choice in the UI (the engine keeps them; see the product decision above).
- The Mail budget itself; Mail defines it later on this policy.
- Syncing the setting between devices or storing it on the server.
- UI preferences (theme, view mode, sort). They are not synced user data and stay in localStorage.

## Affected packages

- packages/apps

## Technical constraints

- **One gate.** `storagePolicy(app)` is the only read path. No app reads the storage key itself. Same rule as shared-by-default: the logic lives in `src/lib`, apps only declare their app id and budget.
- **Per browser profile.** The setting lives in localStorage on the device. It must be readable before the first Dexie open, so it cannot live inside an account database.
- **Budget is an object per app.** `lean` needs app-specific limits (Mail: recent days, body size; Drive: file size; Chat: recent messages). The policy stores the numbers, the app defines the shape. The Drive and Docs budget has its own `autoBodySync` flag and `maxFileSizeBytes` cap, separate from the mode, so a device with body sync off stays off in every mode.
- **Every registered domain has one governing app.** `drive` and `docs` follow Drive and Docs, `notes` follows Notes, `tasks` follows Tasks, `contacts` follows Contacts, `calendars` follows Calendar, and `meet-chat` follows Chat. `versions` follows the app of the document it versions (Docs or Notes). The contract test fails on a registered domain with no governing app.
- **Migration is not a mode change.** The device profile stays unasked and every app stays `full`, so the device is asked once at the next sign-in. `contentSyncEnabled` and `maxFileSizeBytes` are copied into the Drive and Docs budget (`autoBodySync`, `maxFileSizeBytes`) and keep gating automatic body sync while the mode is `full`: `false` stays off, and the cap still applies when sync is on, including the default cap when the old key is absent. The migration is a synchronous read of localStorage. Two tabs migrating at once write the same value from the same input, so it needs no lock. It writes the new key, keeps the old key for one release instead of removing it, and skips when the new key is already present. When neither key exists, nothing is migrated or written: every tab reads the same defaults (body sync on, 8 MiB cap), so there is no race between tabs. It deletes no IndexedDB, y-indexeddb or outbox data.
- **Old and new bundles coexist.** A service worker that never got the skip-waiting handler (#2756) keeps an old bundle running next to the new one until every tab closes. The old bundle still reads the old key, so removing it would turn body sync back on for users who turned it off. The old key is removed one release later. Nothing in the new bundle may delete a localStorage key that the previous release still reads, so the sign-out wipe skips `wgw.offline.deviceContentSettings` for this release; every other `wgw.offline.` key is still deleted. The two bundles stay in step through the policy module: it writes the Drive and Docs budget (one shared value) through to the old key (`contentSyncEnabled`, `maxFileSizeBytes`), and it remembers the last value it wrote there. A different value in the old key was written by the previous release, and the later write wins: it is adopted into the Drive budget and the Docs budget, and every later edit of the old key is adopted the same way. The remembered last write keeps the write-through from being adopted again.
- **Memory adapters keep the interface.** Off mode swaps the storage backend behind the existing mirror-cache, outbox and collab persistence interfaces. Call sites do not branch on the mode.
- **Write path stays honest.** In `off`, a failed write when offline surfaces as "not saved until online". It never silently drops the change.
- **Policy key survives sign-out.** The policy and profile live under a `wgw.device.` localStorage prefix, outside the `wgw.offline.` prefix that `removeOfflineLocalStorageKeys` deletes. Every sign-out, on both profiles, keeps them, so an own-profile user who switches accounts keeps their modes and budgets, and the profile question is not asked again. The logout wipe test is updated to assert this, and to assert that the old settings key is left in place.
- **Logout.** The wipe is split per domain. On an own profile it keeps today's prompt with the unsent-change count and the queued-upload count. On a shared profile it runs every domain wipe without a prompt when nothing is unsent and no upload is queued. When there are unsent changes or queued uploads, one dialog shows both counts first, so files that never reached the server are not discarded unseen.
- **Cross-tab.** Mode changes broadcast over the existing cross-tab topic so a second tab switches adapters and drops its open databases.
- **Service worker.** Shared profile registers the shell-only cache strategy. No push subscription is created.
- **Client transport.** No new API. This is client-only.

## Edge cases

- Lowering a mode while work is unsent: the confirm counts exactly the rows that wipe deletes: that app's outbox rows, its pending collab bodies and, for Drive, the queued uploads. The engine wipes one app alone and its confirm never shows the device-wide logout total. In the UI, the only way down is switching a device from `own` to `shared`, which wipes every app after one confirm with the summed counts. The upload queue is not deleted unless its count was shown. Switching from `shared` to `own` needs no confirm.
- Lowering a mode with a second tab open on that app: the tab reloads its data from the network, with no stale mirror reads.
- Raising from `off` to `lean` or `full` while offline: every open tab first copies its in-memory outbox and Y.Doc into the durable backend, and only then discards the memory backend. Other tabs drop or reload only after that. If a copy fails, the mode stays unchanged and the memory contents stay. When the copy succeeds, the setting is saved and sync starts on the next connection.
- Browser blocks IndexedDB (private window): the policy falls back to `off` for every app and shows that once.
- Existing devices after the update: they keep today's behavior (profile unasked and treated as `own`, all apps `full`) and are asked the profile question once at the next sign-in. Nothing is wiped by the migration.
- A collab document open in `off` while the signaling peer disconnects: the in-memory Y.Doc keeps the edits and warns on tab close.
- A device that signs in with a second account: the policy is per device, not per account, and applies to both.
