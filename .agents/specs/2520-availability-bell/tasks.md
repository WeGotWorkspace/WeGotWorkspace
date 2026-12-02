# Engineering tasks — Team availability push doorbell

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `bell-server` (#2520) | builder | api, security, testing | `packages/api/app/Services/Calendars/Availability/TeamAvailabilityPushState.php` (new), `packages/api/app/Services/Jmap/Push/JmapPushStateResolver.php`, `packages/api/app/Services/Jmap/JmapCapabilities.php`, `packages/api/tests/Feature/Jmap/JmapPushTeamAvailabilityStateTest.php`, `packages/api/openapi/openapi.json` | `php scripts/done-gate.php`; `vendor/bin/phpunit tests/Feature/Jmap/JmapPushTeamAvailabilityStateTest.php` |
| `bell-client` (#2520) | builder | workspace, testing | `packages/apps/src/calendar-core/src/use-team-availability.ts`, `packages/apps/src/lib/live/use-coalesced-pull.ts` (new), `tools/network-polls-ratchet.test.mjs`, `packages/apps/e2e/traffic-budget.spec.ts` | `pnpm --dir packages/apps exec vitest run src/calendar-core src/lib/live`; `tools/node-test.sh tools/network-polls-ratchet.test.mjs` |
| `bell-docs` (#2520) | builder | document | `docs/architecture/jmap-push.md`, `docs/realtime-capacity.md`, `.agents/specs/1907-team-availability/spec.md` | `pnpm run check:agent-docs` |
| `bell-scope-ticked` (#2520, optional) | builder | api, workspace, security | `packages/api/app/Http/Controllers/Api/V1/Jmap/JmapEventSourceController.php`, `packages/apps/src/lib/api/wgw/push-heartbeat-peers.ts`, `TeamAvailabilityPushState.php` | `php scripts/done-gate.php`; `pnpm --dir packages/apps exec vitest run src/lib/api src/calendar-core` |

## Notes

- Chunk ids match `plan.md`. Order: server, client, docs; scope-ticked only after Q2.
- The bench harness lives in the author's session notes for now; chunk A commits a version that skips unless `OUT_FILE` is set (precedent: the scratch benchmarks of #2359 and #2362).
- On scope change: update #2520 first, then re-sync these files and the body-hash in `spec.md`.
