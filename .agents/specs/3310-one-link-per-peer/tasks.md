# Engineering tasks — One presence link per remote browser

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

Build order: M, then A and B (parallel), then C, then D, then V. Every chunk is non-UI: nothing a user sees changes.

| id | size | owner / agent | skill | key paths | verify command |
|----|------|---------------|-------|-----------|----------------|
| `chunk-m-baseline` | small | builder | testing | `packages/apps/e2e/traffic-shared-teams.spec.ts` (new), `packages/apps/e2e/helpers/traffic-meter.ts` | `pnpm --dir packages/apps exec playwright test -c playwright.traffic.config.mjs e2e/traffic-shared-teams.spec.ts` |
| `chunk-a-link-key` | small | builder | api, security | `packages/api/openapi/openapi.json`, `packages/api/app/Services/Rtc/Signaling/HttpSignalingStore.php`, `RtcSignalingPolicy.php`, `RtcPeerCaps.php`, `packages/api/app/Services/Principal/PrincipalSignalingService.php`, `packages/api/tests/Feature/Principal/PresenceLinkKeyTest.php` (new) | `composer --working-dir=packages/api done-gate` |
| `chunk-b-pair-table` | medium | builder | workspace | `packages/apps/src/lib/rtc/session/shared-room-links.ts` (new), `room-frame-envelope.ts` (new), their tests | `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/shared-room-links.test.ts src/lib/rtc/session/room-frame-envelope.test.ts` |
| `chunk-c-kernel-hook` | small | builder, Meet lead reviews | workspace, meet | `packages/apps/src/lib/rtc/session/peer-mesh.ts` (line-neutral), `peer-mesh-options.ts`, `create-rtc-session.ts`, `packages/apps/src/lib/rtc/types.ts`, `packages/apps/src/lib/rtc/signaling/http-client.ts` | `pnpm --dir packages/apps exec vitest run src/lib/rtc/session src/meet-core/src/meet-rtc-session.test.ts` |
| `chunk-d-presence-wiring` | large | builder | workspace | `packages/apps/src/presence-core/src/presence-rtc-session.ts`, `team-presence-session.ts`, `presence-provider.tsx`, `packages/apps/src/lib/rtc/signaling/create-client.ts`, `packages/apps/e2e/presence-shared-link.spec.ts` (new) | `pnpm --dir packages/apps exec vitest run src/presence-core src/lib/rtc/session` and the e2e list in plan.md, chunk D |
| `chunk-v-verify` | small | lead | testing, document | `packages/apps/e2e/traffic-shared-teams.spec.ts`, `docs/realtime-capacity.md`, `packages/apps/src/lib/rtc/README.md` | `WGW_TRAFFIC_ENFORCE=1 pnpm --dir packages/apps exec playwright test -c playwright.traffic.config.mjs e2e/traffic-shared-teams.spec.ts` |

## Per chunk: what to measure

| Chunk | Number | Expected |
|---|---|---|
| M (main today) | connections to one remote browser, 1 / 6 shared Teams | 1 / 6 |
| M (main today) | API requests in minute 1, 1 / 6 shared Teams | about 45 / 85–99 |
| M (main today) | room signaling posts in minute 1, 6 shared Teams | 12 |
| V (after D) | connections to one remote browser, 1 / 6 shared Teams | 1 / 1 |
| V (after D) | API requests in minute 1, 6 shared Teams | about 60 |
| V (after D) | room signaling posts in minute 1, 6 shared Teams | 2 |
| V (after D, Meet lead's harness) | connections on a phone in a 10-person call, users share several Teams | 9 presence + 9 call |

## Notes

- Chunk `id` values must match `plan.md` chunk IDs and multitask handoff names.
- On scope change: update the **issue first**, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.
- Not touched by any chunk: Meet media and call code (`packages/apps/src/meet-core/`, `packages/apps/src/lib/rtc/frames/`), Docs save code, `docs-collab-http-sync.ts`.
- Nothing is filed and no PR is open: plan.md, Open decisions Q5.
- Open decisions Q1 to Q5 in plan.md are Wouter's; chunk A waits for Q4, chunk D for Q2, chunk V answers Q1 and Q3.
