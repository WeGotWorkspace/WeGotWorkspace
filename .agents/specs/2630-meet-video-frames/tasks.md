# Engineering tasks — Meet video passed on as encoded frames over the data channel

**Not** a copy of the GitHub issue `- [ ]` acceptance checklists. This file maps the Epic's slices to chunks for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)
Source plan: [plan.md](./plan.md)
Epic: #2630. Slices: #2631–#2640. Follow-up: #2629.

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | issue | size | owner / agent | skill | key paths | verify command |
|----|-------|------|---------------|-------|-----------|----------------|
| `chunk-a-wire` | #2631 | medium | builder | workspace | `packages/apps/src/lib/rtc/frames/frames-wire.ts`, `frames-reassembler.ts`, `frames-link-out.ts`, `frames-channels.ts`; `src/lib/rtc/session/meet-relay-frames.ts` (`frames-cap`) | `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames src/lib/rtc/session/meet-data-channel.test.ts` |
| `chunk-b-encode` | #2632 | medium | builder | workspace | `src/lib/rtc/frames/frames-capture.ts`, `frames-encoder.ts`, `frames-encode-host.ts` (the encode half of `frames-codec-worker.ts`), `frames-encode-client.ts`; `stories/frames-encode.stories.tsx` (browser round trip) | `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames/frames-capture.test.ts src/lib/rtc/frames/frames-encoder.test.ts src/lib/rtc/frames/frames-encode.test.ts` |
| `chunk-c-decode` | #2633 | medium | builder | workspace | `src/lib/rtc/frames/frames-receiver.ts`, `frames-render.ts`, `frames-codec-worker.ts` | `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames/frames-receiver.test.ts src/lib/rtc/frames/frames-render.test.ts` |
| `chunk-d-rollout-gate` | #2634 | small | builder | api | `packages/api/app/Services/Rtc/RtcSettingsService.php`, `app/Support/AppVersion.php`, `MeetSignalingService.php`, `openapi/schemas/rtc/rtc-signaling.json`; `packages/apps/src/lib/rtc/signaling/http-client.ts` | `php scripts/done-gate.php` (packages/api) |
| `chunk-e-relay-carrier` | #2634 | large | builder | workspace | `src/meet-core/src/meet-relay-tree.ts`, `meet-relay-plan.ts`, `meet-relay-forward.ts`, `meet-relay-child.ts`, new `meet-relay-frames-carrier.ts`, `meet-frames-lip-sync.ts`; `e2e/meet-video-frames.spec.ts` | `pnpm --dir packages/apps exec vitest run src/meet-core` + `playwright test --config playwright.live.config.mjs e2e/meet-video-frames.spec.ts e2e/meet-relay-tree.spec.ts` |
| `chunk-g-recovery` | #2635 | medium | builder | workspace | `src/lib/rtc/frames/frames-link-out.ts`, `frames-receiver.ts`, `src/meet-core/src/meet-relay-frames-carrier.ts`; the recovery test in `e2e/meet-video-frames.spec.ts` | `playwright test --config playwright.live.config.mjs e2e/meet-video-frames.spec.ts` |
| `chunk-h-lip-sync` | #2636 | medium | builder | workspace | `src/lib/rtc/frames/frames-clock.ts`, `frames-sync.ts` | `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames/frames-clock.test.ts src/lib/rtc/frames/frames-sync.test.ts` |
| `chunk-i-codec` | #2637 | small | builder | workspace | `src/lib/rtc/frames/frames-codec-choice.ts` | `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames/frames-codec-choice.test.ts` |
| `chunk-j-small-rung` | #2638 | medium | builder | workspace | `src/lib/rtc/frames/frames-encoder.ts`, `src/meet-core/src/meet-relay-frames-carrier.ts` | `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames src/meet-core/src/meet-relay-tree.test.ts` |
| `chunk-k-share` | #2639 | medium | builder | workspace | `src/meet-core/src/meet-relay-frames-carrier.ts`, `src/lib/rtc/frames/frames-capture.ts`; `e2e/meet-video-frames-share.spec.ts` | `playwright test --config playwright.live.config.mjs e2e/meet-video-frames-share.spec.ts` |
| `chunk-l-gate` | #2640 | medium | lead + Wouter (devices, release OK) | testing | `.agents/specs/2630-meet-video-frames/measurements-2640.md`; the released constant in `packages/api`; at release the old switch (`SettingKeys.php`, `RtcSettingsService.php`, OpenAPI) and its row in `src/admin-core/`, and the cap link | checklist in #2640 |

## Order

`chunk-a-wire` and `chunk-d-rollout-gate` first → `chunk-b-encode` and `chunk-c-decode` in parallel → `chunk-e-relay-carrier` → `chunk-g-recovery`, `chunk-h-lip-sync` and `chunk-i-codec` in parallel → `chunk-j-small-rung` → `chunk-k-share` → `chunk-l-gate`.

## Notes

- Chunk `id` values match `plan.md` chunk IDs and multitask handoff names.
- On scope change: update the **issue first**, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.
- The spike prototype (branch `spike/meet-datachannel-frames`) is a reference, not code to copy as is: it is plain JS without tests, and it has no trust checks or limits.
