# Engineering tasks — Per-device, per-app storage policy

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `storage-policy-core` | builder | workspace | `packages/apps/src/lib/offline/core/` | `pnpm --dir packages/apps exec vitest run src/lib/offline/core` |
| `storage-wipe-per-domain` | builder | workspace | `packages/apps/src/lib/offline/core/offline-wipe.ts` | `pnpm --dir packages/apps exec vitest run src/lib/offline/core/offline-wipe` |
| `storage-memory-adapters` | builder | workspace | `packages/apps/src/lib/offline/core/`, `packages/apps/src/lib/collab/` | `pnpm --dir packages/apps exec vitest run src/lib/offline src/lib/collab` |
| `storage-lean-hooks` | builder | workspace | `packages/apps/src/lib/offline/` | `pnpm --dir packages/apps exec vitest run src/lib/offline` |
| `storage-shared-profile` | builder | workspace | `packages/apps/src/lib/offline/core/`, `packages/apps/src/sw.ts` | `pnpm --dir packages/apps exec vitest run src/lib/offline/core/offline-storage-gate` |
| `storage-settings-pane` | builder | apps-ui | `packages/apps/src/settings-core/src/settings-offline-pane.tsx` (own or shared choice only) | `pnpm --dir packages/apps exec vitest run src/settings-core` |
| `storage-gate-contract` | builder | testing | `packages/apps/src/lib/offline/core/`, `tools/` | `pnpm --dir packages/apps exec vitest run src/lib/offline/core/offline-storage-gate && pnpm run check:agent-docs` |

## Notes

- Chunk `id` values match `plan.md`. Order: `storage-policy-core` first; wipe, memory adapters and lean hooks in parallel; then shared profile; then the pane; then the contract test.
- On scope change: update Epic #2642 first, then re-sync spec, plan and tasks and the `Source:` body-hash in spec.md.
