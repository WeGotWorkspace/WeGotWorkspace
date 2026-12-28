# Storage policy architecture

Canonical reference for what the apps may keep on a device. Tracked in [#2642](https://github.com/WeGotWorkspace/wegotworkspace/issues/2642).

Every write of synced user data to the device (Dexie mirrors, the outbox, y-indexeddb collab rooms, service worker caches, push) goes through one policy. It answers per app and per device: keep everything (`full`), keep recent and opened items (`lean`, same durable database as `full`; inbound sync keeps only that window), or keep nothing (`off`).

## Model

| Concept        | Where                                                              | Rule                                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Policy         | `packages/apps/src/lib/offline/core/storage-policy.ts`             | `storagePolicy(app)` is the only read path. No app reads the storage key itself.                                                                                             |
| Storage        | `localStorage` key `wgw.device.storagePolicy`                      | Per browser profile, outside the `wgw.offline.` prefix. A sign-out the user starts removes it with the account data; a session that ends by itself keeps it.                 |
| Device profile | `own`, `shared`, or unanswered (`null`)                            | `shared` defaults every app to `off`. Every fresh sign-in on a device without a profile asks "Whose device is this?"; until it is answered nothing is kept (as on `shared`). |
| Budget         | per app; Drive and Docs also `autoBodySync` and `maxFileSizeBytes` | Migrated from the old `wgw.offline.deviceContentSettings`, which stays for one release and is kept in step.                                                                  |
| Governing app  | `appForOfflineDomain(domain)`                                      | Every registered offline domain names one app. The contract test fails on a domain with none.                                                                                |

## Backends

- `full` and `lean`: IndexedDB account database (`offlineDbForAccount`) and y-indexeddb rooms (`openCollabPersistence`).
- `off`: an in-memory twin behind the same interfaces. Nothing reaches IndexedDB or `localStorage`. A failed write while offline is shown as "not saved until online" (`useUnsavedInMemory`).
- Shared profile: no push subscription, no persisted collab room whatever the app mode, and the service worker stays shell-only (it precaches the build and caches no API responses).

## Changing a mode

- Lowering wipes the app after the user saw the exact counts (`countDomainWipe`). Queued Drive uploads are only deleted when their count was shown.
- Raising copies each open tab's memory into the durable backend first (`changeStorageMode`); a failed copy leaves the mode unchanged. Other tabs follow over the cross-tab topic.

## Sign-out

- Own profile: today's prompt with the unsent-change and queued-upload counts.
- Shared profile: the sign-out always asks. The dialog shows the same device-wide counts as the wipe (including collab rooms and the memory of other open tabs, asked over one cross-tab topic; `useSharedSignOutPlan`). Cancel changes nothing. The wipe clears the in-memory data of every tab and every localStorage key outside a small allowlist.
- A sign-out the user starts also removes the device choice (`wgw.device.*`), so the next sign-in, by anyone, is asked again.
- A session that ends by itself (expired, rejected): an own device keeps its data; a shared device wipes everything without asking.

## Contract

`packages/apps/src/lib/offline/core/offline-storage-gate.test.ts` is the guard: every registered domain and every app in `off` is run against spies on IndexedDB and `localStorage`, a shared sign-out must leave no synced data, and only an allowlist of gate modules may open a durable store. See also [Offline platform](../../packages/apps/docs/offline-platform.md#storage-policy).
