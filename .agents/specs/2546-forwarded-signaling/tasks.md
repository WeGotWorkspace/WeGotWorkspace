# Engineering tasks — Forwarded signaling

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks which chunk
implements which technical piece.

Source spec: [spec.md](./spec.md)
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim
are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `chunk-a-fp` | builder | api, workspace | `packages/api/app/Services/Rtc/Signaling/`, `packages/api/database/migrations/wgw/`, `packages/api/openapi/schemas/rtc/rtc-signaling.json`, `packages/apps/src/lib/rtc/session/mesh-certificate.ts`, `mesh-peer-dialer.ts`, `lib/rtc/signaling/http-client.ts` | `composer --working-dir=packages/api test -- --filter=RtcCertFingerprint`; `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/mesh-certificate.test.ts` |
| `chunk-b-forwarder` | builder | workspace, security | `packages/apps/src/lib/rtc/session/forward-*.ts`, `peer-mesh.ts`, `bindings.ts`, `meet-data-channel.ts`, `create-rtc-session.ts`, `peer-link-signal.ts` | `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/forward-` |
| `chunk-c-meet` | builder | workspace | `packages/apps/src/meet-core/src/meet-forward-policy.ts`, `meet-rtc-session.ts`, `e2e/meet-forwarded-signal.spec.ts`, `e2e/forwarded-signal-tamper.spec.ts`, `docs/realtime-capacity.md` | `pnpm --dir packages/apps exec playwright test e2e/meet-forwarded-signal.spec.ts e2e/forwarded-signal-tamper.spec.ts` |
| `chunk-d-presence` | builder | workspace | `packages/apps/src/presence-core/src/presence-rtc-session.ts`, `e2e/presence-forwarded-signal.spec.ts`, `docs/realtime-capacity.md` | `pnpm --dir packages/apps exec playwright test e2e/presence-forwarded-signal.spec.ts` |
| `chunk-e-collab` | builder | workspace | `packages/apps/src/text-editor-core/docs-collab/docs-forward-policy.ts`, `docs-rtc-session.ts`, `e2e/docs-collab-forwarded-signal.spec.ts`, `docs/realtime-capacity.md` | `pnpm --dir packages/apps exec playwright test e2e/docs-collab-forwarded-signal.spec.ts` |
| `chunk-f-rebuild` | builder | workspace | `packages/apps/src/lib/rtc/session/mesh-connectivity.ts`, `forward-signal.ts`, `ice-recovery.ts`, `docs/realtime-capacity.md` | `pnpm --dir packages/apps exec playwright test e2e/meet-reconnect-after-stall.spec.ts` |

## Notes

- Chunk `id` values match `plan.md`.
- Each chunk is one PR. Chunks without visible UI (all of them) land after the review loop
  approves the current head and required CI is green.
- Measurement runs take `meet-e2e.lock` in the session notes folder and use the own stack
  (php-fpm, MariaDB, production build).
- On scope change: update #2546 first, then re-sync spec, plan, tasks and the body-hash.
