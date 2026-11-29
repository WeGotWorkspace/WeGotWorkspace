# Engineering tasks — Meet video hints per connection

**Not** a copy of the GitHub issue `- [ ]` acceptance checklists. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

`meet-core` below means `packages/apps/src/meet-core/src/`; `rtc-session` means `packages/apps/src/lib/rtc/session/`.

## Order

1. **#2463** — chunks A and B in parallel, then C and D in parallel. One PR closes #2463.
2. **#2464** — after #2463 is merged: chunk E, then chunk F. One PR closes #2464.

## Chunks

| id | issue | owner / agent | skill | key paths | verify command |
|----|-------|---------------|-------|-----------|----------------|
| `chunk-a-view-frame` | #2463 | builder | workspace | `rtc-session/meet-data-channel.ts`, `meet-core/meet-poll-poke.ts` | `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/meet-data-channel.test.ts src/meet-core/src/meet-poll-poke.test.ts` |
| `chunk-b-ladder` | #2463 | builder | workspace | `meet-core/meet-video-hints.ts` (new), `meet-core/meet-video-sender.ts` | `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-video-hints.test.ts src/meet-core/src/meet-video-sender.test.ts` |
| `chunk-c-sender-apply` | #2463 | builder | workspace | `meet-core/meet-send-encoding.ts`, `meet-core/meet-video-sender.ts`, `meet-core/meet-rtc-session.ts`, `meet-core/use-meet-call-session.ts` | `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-send-encoding.test.ts src/meet-core/src/meet-video-sender.test.ts src/meet-core/src/meet-rtc-session.test.ts` |
| `chunk-d-receiver-report` | #2463 | builder | workspace | `meet-core/meet-view-registry.ts` (new), `meet-core/use-meet-view-report.ts` (new), `meet-core/meet-peer-tile.tsx` (`omitPlayback` only; `hideVideo` is chunk E), `rtc-session/meet-data-channel.ts`, `rtc-session/mesh-peer-dialer.ts`, `rtc-session/peer-mesh-options.ts`, `packages/apps/e2e/meet-video-hints.spec.ts` (new), `packages/apps/e2e/meet-video-hints-measure.spec.ts` (new) | `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-view-registry.test.ts src/meet-core/src/meet-peer-tile.test.tsx` and `pnpm --dir packages/apps exec playwright test e2e/meet-video-hints.spec.ts` |
| `chunk-e-not-shown` | #2464 | builder | workspace | `meet-core/meet-view-registry.ts`, `meet-core/use-meet-view-report.ts`, `meet-core/meet-call-mini-player.tsx`, `meet-core/meet-peer-tile.tsx`, `packages/apps/e2e/meet-video-hints.spec.ts` | `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-view-registry.test.ts src/meet-core/src/meet-call-mini-player.test.tsx` and `pnpm --dir packages/apps exec playwright test e2e/meet-video-hints.spec.ts` |
| `chunk-f-featured` | #2464 | builder | workspace | `meet-core/meet-video-hints.ts`, `meet-core/meet-send-encoding.ts`, `meet-core/meet-call-expanded.tsx` | `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-video-hints.test.ts src/meet-core/src/meet-send-encoding.test.ts src/meet-core/src/meet-call-expanded.test.tsx` and `pnpm --dir packages/apps exec playwright test e2e/meet-video-hints.spec.ts` |

## Tests per acceptance criterion

Test names are the `it(...)` titles. New files are marked (new).

### #2463 — Receivers tell senders what they show, and senders apply it per connection

| Acceptance criterion | Chunk | Tests |
|---|---|---|
| New frame type, validated, size limit, old clients ignore it, sender is the connection | A | `rtc-session/meet-data-channel.test.ts`: `parses a view frame and ignores sender and unknown fields`; `drops a view frame over 256 bytes before parsing`; `drops a view frame with another version, a bad type or an out-of-range size`; `reads no size from a view frame that is not shown`; `does not treat a view frame as chat`. `meet-core/meet-poll-poke.test.ts`: `routes a view frame to onView and never to onChat`. `meet-core/meet-rtc-session.test.ts`: `stores a view hint under the remote id of the connection it arrived on` |
| Sender applies per connection with `setParameters`, ladder plus 540p, fps 12/15/24, no renegotiation | B, C | `meet-core/meet-video-hints.test.ts` (new): `picks the smallest rung that covers the tile in contain fit`; `caps the display ratio at 2`; `uses the 540p rung for a tile that needs it`; `caps frame rate at 12, 15 or 24 by tile height`. `meet-core/meet-send-encoding.test.ts`: `applies a view hint to that connection only`; `applies a view hint without a new offer` |
| Always clamped by today's ceilings, unit test per ceiling | B | `meet-core/meet-video-hints.test.ts` (new): `clamps a hint to the peer-count profile`; `clamps a hint to the admin limit`; `clamps a hint to the relay limit on a relayed link`; `clamps a hint to the low-data limit`; `sends no camera under an audio ceiling whatever the hint` |
| Receiver debounces, hysteresis up fast down slow; one keyframe per step, no freeze | D | `meet-core/meet-view-registry.test.ts` (new): `sends a step up after the short debounce`; `sends a step down only after the hold`; `ignores a size change inside the band`; `sends at most four frames per second per connection`; `steps down only when 0.85 times the need is at most 0.9 times the lower rung`; `clamps dpr and size into the wire ranges before sending`; `keeps the last size when an element measures zero`; `re-sends the current view when the data channel opens`. `packages/apps/e2e/meet-video-hints.spec.ts` (new): `a resolution step costs at most one keyframe and no freeze` |
| A peer that sends no hint is treated exactly as today | C | `meet-core/meet-send-encoding.test.ts`: `applies today's parameters to a link with no view hint`; `ignores a hint stored for a peer connection that was replaced`; `keeps a hint that arrived on the new connection before the replacement`; `uses active false, not the shared camera track, for a per-link audio ceiling` |
| A browser that ignores a parameter still works | C | `meet-core/meet-video-sender.test.ts`: `keeps resolution and bitrate when the browser ignores maxFramerate`; `retries once without maxFramerate when setParameters rejects`; `keeps the previous parameters when the retry also rejects` |
| Local run with fake media shows lower bitrate and encode time, docked grid of 4 and 6 | D | `packages/apps/e2e/meet-video-hints-measure.spec.ts` (new, skipped unless `WGW_MEET_MEASURE=1`): `docked grid of 4: before and after`; `docked grid of 6: before and after`. Output table posted on the PR |

### #2464 — Hidden tabs and tiles that are not shown receive audio only, and a pinned video gets the size it needs

| Acceptance criterion | Chunk | Tests |
|---|---|---|
| Hidden tab reports nothing shown; senders pause video, audio flows; resume within a second; hidden tab still sends | E | `meet-core/meet-view-registry.test.ts`: `reports nothing shown while the document is hidden, after the hold`; `reports shown again through the up path when visible`; `resumes a paused link when the receiver's dpr is outside the wire range`. `meet-core/meet-video-sender.test.ts`: `pauses only the video encoding of that link`; `never disables the shared camera track or the audio sender for a pause`. `packages/apps/e2e/meet-video-hints.spec.ts`: `a hidden tab stops receiving video while audio keeps flowing`; `video resumes within a second when the tab is shown`; `a hidden tab keeps sending its own video` |
| A tile that is not rendered reports not shown; low data lowers received bytes | E | `meet-core/meet-view-registry.test.ts`: `reports not shown for a remote with no registered element`. `meet-core/meet-peer-tile.test.tsx`: `a tile with hideVideo registers no view`; `a tile registers its view before any frame arrives`. `packages/apps/e2e/meet-video-hints.spec.ts`: `low-data mode lowers received video bytes` |
| Featured tile reports its large size, gets a matching picture clamped by today's ceilings; filmstrip copy adds no link | F | `meet-core/meet-video-hints.test.ts`: `lets a featured link rise above the peer-count profile up to the admin, relay and low-data limits`; `keeps the viewer total within today's total by lowering only the featured request`; `counts a link that is not shown as zero in the viewer total`; `re-checks the viewer total when another link turns on and lowers the featured request without the hold`; `matches the worked examples for 3, 4 and 5 people docked and 4 people wide`. `meet-core/meet-call-expanded.test.tsx` (new): `only the featured copy of a pinned peer reports a view, with featured set` |
| Mini player or picture-in-picture counts as one small shown tile | E | `meet-core/meet-call-mini-player.test.tsx`: `the mini player registers its subject as one small shown tile`; `the mini player registers its subject while it shows the avatar`. `meet-core/meet-view-registry.test.ts`: `a remote video in picture-in-picture counts as one small shown tile while the document is hidden` |
| Unit tests for layout and visibility to hints; e2e with two contexts, one hidden | E, F | The rows above. The e2e hides a page by bringing a second page of the same browser context to the front and asserts `document.visibilityState === "hidden"` before it measures, so it cannot pass without a real hidden page |

## Notes

- Chunk `id` values match `plan.md` chunk ids.
- Test commit before the code commit in each chunk.
- `apps-e2e` runs only in the merge queue; each Task PR adds the `run-full-ci` label so the new e2e runs on the PR.
- On scope change: update the **issue first**, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.
