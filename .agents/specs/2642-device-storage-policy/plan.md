# Per-device, per-app storage policy

Derived from [spec.md](./spec.md). Chunk layout for sequential implementation with some parallel work.

## Goal

One storage policy gates every write of synced user data to the device, per app and per device profile, with modes `full`, `lean` and `off`. The UI exposes only the device profile: `own` keeps everything, `shared` keeps nothing (product decision 2026-12-17).

## Budget

Draws from the offline and sync budget, and displaces the per-app hard-coded mirror behavior. Each app's `lean` budget is the only new per-app number.

## Non-goals

- Encryption at rest.
- Settings and Admin.
- Per-file or per-folder choices.
- The Mail budget implementation (its shape is decided in the spec: per mailbox, two time windows).

## What exists

- A device-wide setting with only `contentSyncEnabled` and `maxFileSizeBytes`, in localStorage. `path: packages/apps/src/lib/offline/core/offline-device-settings.ts:43`
- Drive content sync reads that setting and nothing else gates its lists. `path: packages/apps/src/lib/offline/drive/drive-content-sync.ts:234`
- Domains register Dexie tables at module load and always mirror. `path: packages/apps/src/lib/offline/core/offline-db.ts:30`
- Collab rooms persist through y-indexeddb with no off switch. `path: packages/apps/src/lib/collab/docs-collab-persistence.ts:151`
- Logout wipes every account database in one call, with no wipe per app. `path: packages/apps/src/lib/offline/core/offline-wipe.ts:103`
- The Offline settings pane only covers Drive and Docs file contents. `path: packages/apps/src/settings-core/src/settings-offline-pane.tsx:58`

## Considered

Considered: extending `offline-device-settings` with more booleans — rejected, because Mail needs a budget object per app and a boolean cannot carry it.

Considered: one device switch with no per-app override — first rejected, because a user on their own laptop still wants Mail lean and Notes full. Accepted on 2026-12-17 for the UI, because too many options confuse users: the UI offers only own or shared, and the per-app engine stays for later.

Considered: a per-account setting stored on the server — rejected, because the whole point is that the same account on a public computer differs from the same account on a private one.

Considered: a silent safe default of `off` on a new device — rejected, because it breaks offline for first-time users on their own devices. The first-sign-in question is explicit instead.

Considered: removing the old `wgw.offline.deviceContentSettings` key at migration — rejected, because an old bundle that keeps running next to the new one would read no key and turn body sync back on; the key is removed one release later.

Considered: wiping on every mode change without a prompt — rejected, because unsent changes would be lost without notice.

## Affected packages

- packages/apps

## Dependencies

1. Chunk A (policy module) first.
2. Chunks B, C and D can run in parallel after A.
3. Chunk E needs B and C.
4. Chunk F needs A and E.
5. Chunk G needs all earlier chunks.
6. The service worker update fix (#2756) lands before chunk E, which changes the same `sw.ts`.

## Open decisions

None — every choice for this work is made.

## Invariants

- The old Drive and Docs setting keeps working after the migration, and the old key is still present for the previous release: the device stays in mode `full`, a device with `contentSyncEnabled: false` stays off for body sync, and the size cap still applies, including the default cap when the old key is absent. A wrong migration turns body sync back on for users who turned it off, or turns it off when the old key was never stored. Two tabs that both see neither key must leave body sync on. A wrong sign-out wipe deletes the old key, and an old-bundle tab then defaults body sync to on. A wrong write path leaves the old bundle on after body sync is turned off in the new settings. Proof: `path: packages/apps/src/lib/offline/core/offline-device-settings.test.ts` assertion `maps the old content sync setting`, and `cmd: pnpm --dir packages/apps exec vitest run src/lib/offline/core/__tests__/offline-logout-wipe src/lib/offline/core/storage-policy` (the old key survives sign-out, body sync off is written through, a later old-key write is adopted).
- A sign-out the user starts removes the policy and profile, so the next sign-in always asks the profile question; a session that expires by itself keeps them. Until the question is answered, writers treat a signed-out browser with no profile like a shared profile. A wrong change lets a second user inherit the first user's choice, or lets an open tab write account data back after sign-out. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/lib/offline/core/__tests__/offline-logout-wipe`.
- An in-memory edit is never lost to a mode change: it is copied into the durable backend first, or the mode stays unchanged. A wrong change drops edits held only in a tab's memory. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/lib/offline/core/offline-storage-gate`.
- After chunk A, main still works without the next chunk: every app reads `full` by default and behaves as today. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/lib/offline`.
- Unsent changes and queued uploads are never dropped without the user seeing their count first, on a mode change and on a shared-profile sign-out the user starts, which always shows the confirm with the counts. The one exception, decided 2026-12-17, is a forced sign-out (expired session) on a shared profile: it cannot ask and wipes everything, including unsent work. An expired session on an own device keeps its local data. A wrong change loses outbox rows or queued uploads unseen on any other path. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/lib/offline/core/offline-wipe`.
- A shared-profile sign-out leaves no synced data in IndexedDB, y-indexeddb or localStorage. A wrong change leaves a mirror behind. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/lib/offline/core/offline-storage-gate`.

## Chunks

### Chunk A: Policy module and migration

- **id:** `storage-policy-core`
- **Skill:** workspace
- **Inputs:** the existing device setting and its tests — `path: packages/apps/src/lib/offline/core/offline-device-settings.ts:43`
- **Done when:** `storagePolicy(app)`, the device profile, per-app override, per-app budget shape, cross-tab broadcast and the one-time key migration exist and are unit tested. Defaults reproduce today's behavior, and the migration keeps mode `full` with body sync and size cap intact. The policy module writes the Drive budget through to the old key and adopts a later write by the previous release, and the sign-out wipe leaves the old settings key in place for this release.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/offline/core`
- **Parallel with:** none

### Chunk B: Wipe per domain

- **id:** `storage-wipe-per-domain`
- **Skill:** workspace
- **Inputs:** the all-or-nothing wipe and its unsent-change counts — `path: packages/apps/src/lib/offline/core/offline-wipe.ts:103`
- **Done when:** each registered domain and its collab rooms can be wiped alone, with a count of exactly the rows that wipe deletes (outbox rows, pending collab bodies and, for Drive, queued uploads). The policy key lives outside the `wgw.offline.` prefix so the account wipe leaves it, and only the sign-out the user starts removes it afterwards (decided 2026-12-17), and the wipe keeps skipping the old settings key (chunk A) for this release. The logout wipe is built from the same parts and behaves as before.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/offline/core/offline-wipe`
- **Parallel with:** `storage-memory-adapters`, `storage-lean-hooks`

### Chunk C: Memory adapters for `off`

- **id:** `storage-memory-adapters`
- **Skill:** workspace
- **Inputs:** the mirror-cache, outbox store and collab persistence — `path: packages/apps/src/lib/collab/docs-collab-persistence.ts:151`
- **Done when:** mirror-cache, outbox and collab persistence take their backend from the policy. In `off` they run in memory behind the same interface, and a failed write while offline raises the "not saved until online" state.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/offline src/lib/collab`
- **Parallel with:** `storage-wipe-per-domain`, `storage-lean-hooks`

### Chunk D: Lean hooks per app

- **id:** `storage-lean-hooks`
- **Skill:** workspace
- **Inputs:** the Drive and Docs body sync gates — `path: packages/apps/src/lib/offline/drive/drive-content-sync.ts:234`
- **Done when:** (engine only; the UI does not expose `lean`) Drive, Docs, Notes, Tasks, Contacts, Calendar and Chat each declare a `lean` budget and honor it: recent window plus opened or pinned items, no attachments. Drive and Docs keep honoring `autoBodySync` and `maxFileSizeBytes` inside `lean`. Each registered domain, including `versions` and `meet-chat`, names its governing app. The shared helper owns the "detail pass" decision; apps do not hard-code it.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/offline`
- **Parallel with:** `storage-wipe-per-domain`, `storage-memory-adapters`

### Chunk E: Shared profile and first sign-in

- **id:** `storage-shared-profile`
- **Skill:** workspace
- **Inputs:** logout flow and service worker registration — `path: packages/apps/src/lib/offline/core/offline-wipe.ts:103`
- **Done when:** the profile question shows before the first sync. A shared profile asks first at every sign-out with one confirm dialog that says local files are deleted and adds the counts when something is unsent or queued; a forced sign-out wipes without asking. It also creates no push subscription, persists no collab rooms and registers the shell-only service worker. Existing devices see the question once and keep today's behavior until they answer.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/offline/core/offline-storage-gate`
- **Parallel with:** none

### Chunk F: Settings pane

- **id:** `storage-settings-pane`
- **Skill:** apps-ui
- **Inputs:** the current Offline pane — `path: packages/apps/src/settings-core/src/settings-offline-pane.tsx:58`
- **Done when:** the pane offers the own or shared device choice and, on an own device, the Drive maximum file size. There is no per-app list and no `lean` option. Switching either way asks for confirmation and a toast confirms it afterwards. Switching to shared warns that local files are deleted, with the exact summed counts the wipe discards (outbox rows, pending collab bodies, and queued uploads for Drive, which are not deleted unless their count was shown). Switching to own warns that data will now be saved on this device. The own choice also turns Drive body sync on again (`autoBodySync` becomes `true`), so a device migrated with body sync off follows the rule that an own device keeps everything; the Drive maximum file size stays the only Drive setting, there is no separate content-sync toggle, and the existing Clear cache button in the Storage section stays. The profile switch saves only after its confirm is answered; the file size control uses `FieldLabelRow` and autosave. Every control shows the same Saving and Saved tag. The pane and the profile question have mock-tier stories for each state. A person reviews the UI before merge.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/settings-core`
- **Parallel with:** none

### Chunk G: Contract test and docs

- **id:** `storage-gate-contract`
- **Skill:** testing
- **Inputs:** all chunks above
- **Done when:** a repo test fails when synced data is written to IndexedDB, y-indexeddb or localStorage outside the policy gate. The architecture note and the offline docs describe the policy.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/offline/core/offline-storage-gate` and `pnpm run check:agent-docs`
- **Parallel with:** none

- **Chunk V: Cross-chunk verify** — read-only verifier subagent; prompt from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md); `done-when`: verifier `PASS` or `PASS_WITH_NITS` and parent ran [done-checklist](../../skills/developer/done-checklist.md).

## Test plan

- [ ] Unit: policy defaults, migration, per-app override, cross-tab broadcast
- [ ] Unit: each mode against the mirror-cache, outbox and collab persistence
- [ ] Unit: per-domain wipe, unsent-change counts, shared-profile sign-out
- [ ] UI: mock-tier Storybook for the Offline pane (own, shared, switch confirm) and the profile question
- [ ] Browser e2e on a cold profile: first sign-in question, `off` mode, lost connection notice, second tab
- [ ] Contract test: no storage write outside the gate
