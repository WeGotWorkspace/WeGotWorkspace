# Engineering tasks — Local-first import

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `local-import-foundation` | builder | workspace, testing | `packages/apps/src/lib/local-import/` | `pnpm --dir packages/apps exec vitest run src/lib/local-import` |
| `vcard-reader` | builder | workspace, testing | `packages/apps/src/lib/local-import/vcard/` | `pnpm --dir packages/apps exec vitest run src/lib/local-import/vcard` |
| `vcard-quality-gate` | builder | testing, workspace | `packages/apps/src/lib/local-import/vcard/__fixtures__/`, `packages/api/scripts/` (golden generator) | `pnpm test:apps-done-gate` + local real-export run |
| `server-contacts-followups` | builder | api, security | `packages/api/app/Services/Jmap/JmapSetErrors.php`, `packages/api/app/Services/Jmap/JmapCapabilities.php` (request size), `packages/api/app/Services/Contacts/` | `pnpm test:api-done-gate` |
| `contacts-local-first-ui` | builder | apps-ui, workspace, accessibility | `packages/apps/src/contacts-core/src/`, `packages/apps/src/lib/offline/contacts/` | `pnpm test:apps-done-gate` + browser e2e |
| `hidden-tab-behaviour` | builder | apps-ui, workspace | `packages/apps/src/lib/local-import/` | browser e2e (blocked by the open decision) |
| `server-set-followups` | builder | api | `packages/api/app/Services/Tasks/`, `packages/api/app/Services/Jmap/Methods/` | `pnpm test:api-done-gate` |
| `notes-local-first` | builder | workspace, testing | `packages/apps/src/lib/local-import/notes/`, `packages/apps/src/notes-core/src/` | `pnpm --dir packages/apps exec vitest run src/notes-core src/lib/local-import` + browser e2e |
| `tasks-local-first` | builder | workspace, testing | `packages/apps/src/lib/local-import/ics/`, `packages/apps/src/tasks-core/src/` | `pnpm test:apps-done-gate` + browser e2e |
| `calendar-local-first` | builder | workspace, testing | `packages/apps/src/lib/local-import/ics/`, `packages/apps/src/calendar-core/src/` | `pnpm test:apps-done-gate` + browser e2e |
| `apple-archive-layer` | builder | api, security | `packages/api/app/Services/AppleArchive/` | `pnpm test:api-done-gate` |
| `abbu-contacts-adapter` | builder | api | `packages/api/app/Services/Contacts/AppleArchive/`, `packages/api/app/Services/Installer/InstallerEnvChecker.php` | `pnpm test:api-done-gate` |
| `abbu-import-dialog` | builder | apps-ui, storybook | `packages/apps/src/contacts-core/src/contacts-import-dialog.tsx` | `pnpm --dir packages/apps exec vitest run src/contacts-core` + browser e2e |
| `icbu-calendar-adapter` | builder | api | `packages/api/app/Services/Calendars/AppleArchive/` | `pnpm test:api-done-gate` |
| `cross-chunk-verify` | verifier | testing | all of the above | `pnpm test:apps-done-gate`, `pnpm test:api-done-gate` |

## Notes

- Chunk `id` values match `plan.md` chunks A–N and V in order.
- `contacts-local-first-ui`, `hidden-tab-behaviour`, `notes-local-first`, `tasks-local-first`, `calendar-local-first` and `abbu-import-dialog` change visible UI: they wait for the product lead's review before merge.
- `hidden-tab-behaviour` does not start until its open decision in `plan.md` is answered.
- `server-contacts-followups` also raises `maxSizeRequest` to 5,000,000 bytes (capped by `post_max_size`, exposed in the session capabilities); `local-import-foundation` sizes batches from that value.
- `vcard-quality-gate` must be green before any UI chunk merges.
- The real-export run in `vcard-quality-gate` is local only: no export, fixture or log from real data is committed, and the PR carries counts only.
- The paused draft PRs #2576 and #2577 are not edited or closed by this work.
- On scope change: update the **issue first**, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.
