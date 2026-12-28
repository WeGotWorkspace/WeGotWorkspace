# Engineering tasks — Lighter, faster live sync

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `ice-batch` | builder (#2981) | meet, client-transport | `packages/apps/src/lib/rtc/signaling/create-client.ts`, `packages/apps/src/lib/rtc/session/` | `pnpm --dir packages/apps exec vitest run src/lib/rtc` + presence/collab Playwright |
| `wake-layer` | builder (#2982) | live-source | `packages/apps/src/lib/live/wake/`, `packages/apps/src/lib/live/sources.ts` | `pnpm --dir packages/apps exec vitest run src/lib/live` |
| `wake-apps` | builder (#2983) | live-source, workspace | app write paths, `packages/apps/src/lib/offline/core/collection-check-now.ts` | latency + drop-lab Playwright |
| `slow-class` | builder (#2984) | live-source | `packages/apps/src/lib/jmap-client/push/mesh-retry-interval.ts` | `packages/apps/e2e/traffic-budget.spec.ts` |
| `calm-reconnect` | builder (#2985) | meet, client-transport | `packages/apps/src/lib/rtc/` | stall + lid-close cells |
| `one-request` | builder (#2986) | api, client-transport | `packages/api/app/Http/Controllers/Api/V1/Notify/NotificationsController.php`, JMAP sync round | `composer done-gate` shards + Vitest |
| `recheck` | measurer (#2980 re-check section) | testing, live-source, meet | `packages/apps/e2e/traffic-budget.spec.ts`, #2546 | harness on a production preview build |

## Notes

- Chunk `id` values match `plan.md`.
- On scope change: update #2980 first, then re-sync spec/plan/tasks and the `Source:` body-hash.
