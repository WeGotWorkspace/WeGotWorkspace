# Engineering tasks — Doorbell cadence per install profile

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks which agent/chunk implements which technical piece.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

Size is small / medium / large only.

## Chunks

| id                          | owner / agent | skill               | size   | key paths                                                                                                                                                                                                                                                                                    | verify command                                                                                                                                              |
| --------------------------- | ------------- | ------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bell-cadence-announce`     | builder       | api, security       | small  | `packages/api/app/Support/BellCadence.php` (new), `app/Support/TrafficBudget.php`, `config/wgw.php`, `app/Http/Controllers/Api/V1/Jmap/JmapEventSourceController.php`, `openapi/openapi.json`, `tests/Unit/Support/BellCadenceTest.php`, `tests/Feature/Jmap/JmapEventSourceCadenceTest.php` | `php scripts/done-gate.php`                                                                                                                                 |
| `bell-cadence-apply`        | builder       | workspace, security | medium | `packages/apps/src/lib/jmap-client/push/bell-cadence.ts` (new), `event-source-transport.ts`, `mesh-retry-interval.ts`, `src/lib/api/wgw/jmap-push.ts`                                                                                                                                        | `pnpm --dir packages/apps exec vitest run src/lib/jmap-client src/lib/api/wgw`; `node --test tools/network-polls-ratchet.test.mjs`                          |
| `bell-backpressure`         | builder       | api, security       | medium | `packages/api/app/Support/BellBackpressure.php` (new), `JmapEventSourceController.php`, `config/wgw.php`, `tests/Unit/Support/BellBackpressureTest.php`                                                                                                                                      | `php scripts/done-gate.php`                                                                                                                                 |
| `bell-route-limits`         | builder       | api                 | small  | `packages/api/app/Http/RateLimiting/JmapPushRateLimiters.php`, `tests/Feature/Jmap/JmapPushRateLimitTest.php`                                                                                                                                                                                | `vendor/bin/phpunit --filter 'JmapPushRateLimit\|BellCadence'`                                                                                              |
| `bell-cadence-measure-docs` | builder       | testing, document   | medium | `packages/apps/e2e/traffic-budget.spec.ts`, `e2e/helpers/traffic-meter.ts`, `tools/load/rtc-shared-hosting.k6.js`, `tools/network-polls-ratchet.test.mjs`, `docs/realtime-capacity.md`, `docs/architecture/jmap-push.md`, `docs/install-docker.md`, `.agents/specs/2284-traffic-budget/`     | `WGW_TRAFFIC_MINUTES=3 pnpm --dir packages/apps exec playwright test --config playwright.traffic.config.mjs -g "bell cadence"`; `pnpm run check:agent-docs` |
| `bell-slow-class`           | builder       | workspace, api      | medium | `packages/apps/src/presence-core/src/presence-store.ts`, `src/lib/jmap-client/push/mesh-check-now.ts`, `mesh-retry-interval.ts`, `src/lib/offline/core/collection-check-now.ts`, `packages/api/app/Events/NotifyListener.php`                                                                | `pnpm --dir packages/apps exec vitest run src/lib/jmap-client src/presence-core`                                                                            |

## Notes

- Chunk `id` values match `plan.md`.
- The harness hardcodes ports 9080 / 5173; point it at your own ports (`WGW_E2E_API_URL`, `WGW_APPS_E2E_BASE_URL`, `WGW_APPS_E2E_NO_SERVER=1`) and run one stack at a time.
- Chunks A and B may run in parallel; C and D after both; E last.
- On scope change: update #2523 first, then re-sync these files and the body-hash in `spec.md`.
