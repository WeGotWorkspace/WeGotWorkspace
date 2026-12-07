# Meet video passed on as encoded frames over the data channel

Derived from [spec.md](./spec.md). Chunk layout for Epic #2630, slices #2631–#2640. Each chunk names its Task.

## Goal

When the relay tree kicks in for a sender, the sender encodes its camera (and later its share) once with WebCodecs. Direct viewers and relays get the encoded bytes over three negotiated data channels per link, and relays copy them on to their children without an encode. Each link paces itself by dropping temporal layers. Viewers decode in a worker, render into a track that replaces the sender's video in the tile, and show each frame in step with the sender's WebRTC audio. Codec per sender: AV1 > VP9 > VP8, from what every receiver decodes power-efficiently and what the sender can encode in time. Everything sits behind an admin switch that only works while "Pass video on in large calls" is on. Details: [spec.md](./spec.md).

## Budget

Draws from Epic #2630 under Goal WeGotWorkspace/Product#77, milestone 19 step 6.

It displaces:
- the hybrid #2566, parked, proposed to close (open question 2 on the Epic);
- the encoded-transform share #2564, proposed to close (open question 3).

It does not displace:
- the RTP relay tree (#2562, #2563, #2602, #2565). It stays the fallback for senders that cannot encode, and the path for every call with the new switch off.
- the room cap rule of #2627.

#2629 (peer forwarding instead of TURN) waits for chunks E and G.

## Non-goals

- Audio over the data channel, a second relay level, H.264 on this path, sending two codecs at once.
- Phones as relays, a room cap above 12, turning the switch on by default.
- Any change while a sender has 4 or fewer viewers showing it.

## What exists

- The Meet data channel is negotiated with id 1, ordered and reliable. Id 2 is reserved for a future unreliable channel and not opened, which the frames path uses for `vdelta`. `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:8`, `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:10`, `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:174`
- The data channel already carries binary chat frames in 16 KiB chunks with an 8-byte header (message id, chunk index, chunk count). That header has no layer, ref or capture time, so video gets its own format. `path: packages/apps/src/lib/rtc/session/data-channel-frames.ts:1`, `path: packages/apps/src/lib/rtc/session/data-channel-frames.ts:17`
- Relay frames (`relay-cap`, `relay-plan`, `relay-via`, `relay-ok`, `relay-direct`, …) have raw size limits checked before parsing; `frames-cap` follows the same pattern. `path: packages/apps/src/lib/rtc/session/meet-relay-frames.ts:14`, `path: packages/apps/src/lib/rtc/session/meet-relay-frames.ts:148`
- `MeetRtcSession` routes relay frames to the relay tree and starts it only when `limits.relayTree` is true. `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:241`, `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:454`
- The planner holds every tuning value in `MEET_RELAY_TUNING` (K = 4, R = 2, F = 6, uplift 1.5 Mbps, 1 s stall, 30 s hold, 8 cores). Its budget check counts `upliftBps` per relay, which frames mode replaces with the frame stream's bitrate. `path: packages/apps/src/meet-core/src/meet-relay-plan.ts:11`, `path: packages/apps/src/meet-core/src/meet-relay-plan.ts:169`, `path: packages/apps/src/meet-core/src/meet-relay-plan.ts:194`
- The relay forwards today by putting the received track on a relay slot (`replaceTrack`), which the browser re-encodes per child. `path: packages/apps/src/meet-core/src/meet-relay-forward.ts:171`
- The child swaps the track inside the sender's remote stream and swaps back on a 1 s stall; the frames receiver reuses that swap. `path: packages/apps/src/meet-core/src/meet-relay-child.ts:112`, `path: packages/apps/src/meet-core/src/meet-relay-child.ts:121`
- The sender pauses a child's direct link only after `relay-ok`. `path: packages/apps/src/meet-core/src/meet-relay-tree.ts:155`
- Relay eligibility (fine pointer, cores) is read in one place. `path: packages/apps/src/meet-core/src/meet-relay-stats.ts:89`, `path: packages/apps/src/meet-core/src/meet-relay-stats.ts:96`
- The relay tree switch is a stored RTC flag, served in the join result as `rtc.limits.relayTree`, and read by the client. `path: packages/api/app/Services/Settings/SettingKeys.php:66`, `path: packages/api/app/Services/Rtc/RtcSettingsService.php:61`, `path: packages/api/app/Services/Rtc/RtcSettingsService.php:149`, `path: packages/api/app/Services/Meet/MeetSignalingService.php:140`, `path: packages/apps/src/lib/rtc/signaling/http-client.ts:45`
- The room cap is worked out in one place. `path: packages/api/app/Services/Rtc/RtcSettingsService.php:90`
- The admin RTC pane has the "Pass video on in large calls" row. `path: packages/apps/src/admin-core/src/admin-realtime-collaboration-pane.tsx:144`
- The barcode + beep delay probe from #2562 exists and ran unchanged against the spike. `path: packages/apps/e2e/helpers/meet-latency.ts:1`
- No WebCodecs code exists in the app yet:

  ```text
  $ grep -rn "VideoEncoder\|VideoDecoder\|MediaStreamTrackProcessor" packages/apps/src | wc -l
  0
  ```

- The spike prototype is on branch `spike/meet-datachannel-frames`, `packages/apps/spikes/meet-dc-frames/`: `client/wire.js` (28-byte header, 16 KB pieces), `client/link-out.js` (budget pacing, T2/T1/T0 drops, 500 ms key asks), `client/receiver.js`, `client/render.js`, `client/capture.js`, `client/encoder.js`. Its report on #2567:

  > Delay without lip sync (VP8 only): 33 / 41 ms, direct and relayed alike. Extra delay per relay hop: ~0 ms. Relay CPU over a viewer: ~+15 ms/s; forwarding 0.3–0.6.

- #2629 is open and now names #2630 as its parent:

  > Pass media on through another person when two people cannot connect — OPEN

## Considered

Considered: the existing relay tree (#2562) is kept as planner, trust model, fallback and switch gate, and gets a second carrier (frames) next to its RTP relay slot, instead of a second tree. Alternatives:

- **Hybrid forwarding (#2566)**: rejected. It swaps the carrier of a forwarded child between a re-encoded track and an encoded-transform track. Under load the forwarded stream died about 1 s after the swap, and children fell back. Frames never swap carriers under load: a viewer swaps once into frames and once out.
- **Encoded transforms for share (#2564)**: rejected. The relay's RTP sender still owns pacing and bandwidth estimation for a stream it did not encode, which is what stalled in #2566. Frames give each link its own pacing.
- **A media server (SFU)**: rejected. Shared hosting cannot run one, and it breaks "media goes directly between participants".
- **Frames for every call, also small ones**: rejected. Below the tree's kick-in, direct WebRTC video already gives the lowest delay (19 ms direct against 33 ms) and browser congestion control, and Firefox would run on fallbacks for no gain.
- **Audio over the data channel**: rejected by Wouter for now. It would make lip sync exact, but loses WebRTC's audio jitter buffer and echo handling.
- **One reliable channel for everything**: rejected. A lost delta would block every later frame. Phase 1 kept `ordered: false, maxRetransmits: 0` on every browser.
- **Reusing `data-channel-frames.ts`**: rejected. Its header lacks layer, ref and capture time, and it assumes one reliable ordered channel.
- **Control on the `meet` channel**: rejected. Keyframe requests and clock pings would wait behind chat image chunks.
- **Running the channels in a worker**: not possible. No browser can transfer an `RTCDataChannel` (phase 1).
- **H.264 on this path**: rejected. The hardware encoder took 250–530 ms for a keyframe on request, and outside Chrome it has only `L1T2`.
- **Trusting `mediaCapabilities.encodingInfo().powerEfficient`**: rejected. Firefox claims a power-efficient AV1 encode that is software. The sender measures its own encode time instead.
- **One fixed order for every speaker (AV1 > VP9 > VP8)**: kept only as the default and the tie-break. Encoder quality depends on the speaker's browser: Chrome AV1 ≈ VP9 at half of VP8's bits, Firefox VP9 levels off at 41.7 dB, Safari AV1 is broken. Each speaker ranks by its own quality test instead (Epic open question 1, pending Wouter).
- **A fixed per-browser ranking list**: rejected. It goes stale when a browser fixes or breaks an encoder, and it cannot cover phones. A one-time encode → decode test per device and codec gives the same answer, measured.
- **Dual encode (AV1 + VP8) for mixed rooms**: deferred. A second full encode costs about 100 ms/s on a Mac and is expensive on a phone. The room drops to the best shared codec instead (Epic open question 5).
- **Periodic keyframes**: rejected. A 40 KB keyframe goes to every link at once. Keyframes come on request only, coalesced per hop.
- **One stream, no second rung**: rejected. One stream only thins to a quarter of its frame rate, and a small tile would decode 540p for nothing.
- **A client-only flag**: rejected, as in #2562. An admin needs to turn it off per instance without a release.

## Affected packages

- packages/apps
- packages/api

## Dependencies

1. Chunk A (wire, #2631) and chunk D (switch API, #2634) have no dependencies.
2. Chunk B (encode, #2632) and chunk C (decode, #2633) need A for the stream announce and run in parallel.
3. Chunk E (relay carrier and wiring, #2634) needs A, B, C and D.
4. Chunk F (admin row, #2634) needs D and Wouter's answer on open decision 1.
5. Chunks G (recovery, #2635), H (lip sync, #2636) and I (codec choice, #2637) need E and run in parallel. H needs only C to start its pure parts.
6. Chunk J (small rung, #2638) needs E and I.
7. Chunk K (share, #2639) needs E, G and I.
8. Chunk L (real devices and tuning, #2640) needs E to K.

## Open decisions

- [ ] `chunk-i-codec`: whether the speaker's own quality test may override the fixed order AV1 > VP9 > VP8 (Epic open question 1). The chunk can build the pick, the floor and the default order first; the ranking step waits for Wouter.
- [ ] `chunk-f-admin-row`: the switch's label and place in the admin pane. Proposal: a row under "Pass video on in large calls", greyed out while that switch is off. Visible UI waits for Wouter (Epic open question 4). Chunks A to E use the API setting and e2e only, so they do not wait.

Every other choice is made. The values in the tuning object stay open for retuning in chunk L, which is its job.

## Invariants

- Chat and view frames parse as before, and `frames-cap` never reaches chat. A wrong router change shows a capability frame as a chat line or drops chat. Proof: `path: packages/apps/src/lib/rtc/session/meet-data-channel.test.ts` assertion `ignores reserved and unknown types`; `path: packages/apps/src/lib/rtc/session/meet-data-channel.test.ts` assertion `does not treat a view frame as chat`.
- With the switch off, a link opens only the `meet` channel. A wrong channel setup opens id 2 on every call, and an old client gets data on a stream it never created. Proof: `path: packages/apps/src/lib/rtc/session/meet-data-channel.test.ts` assertion `creates the negotiated meet channel and does not open id 2`.
- With the relay tree switch off, nothing of the tree runs, frames included. A wrong gate starts frames without the tree. Proof: `path: packages/apps/src/meet-core/src/meet-rtc-session.test.ts` assertion `drops relay frames when no relay tree runs (switch off)`.
- The join result serves both switches off by default. A wrong default turns frames on for every instance. Proof: `path: packages/api/tests/Feature/Meet/MeetJoinHardeningTest.php` assertion `test_join_serves_the_relay_tree_switch_off_by_default`.
- The RTP tree keeps its rules for senders without frames. A wrong budget change in frames mode moves RTP relays too. Proof: `path: packages/apps/src/meet-core/src/meet-relay-plan.test.ts` assertion `plans nothing with K or fewer viewers showing the camera`; `path: packages/apps/src/meet-core/src/meet-relay-plan.test.ts` assertion `plans two relays with the lowest ids and spreads the children over them`.
- A viewer's direct video is paused only after it confirmed the other carrier. A wrong order leaves a viewer with no picture during the swap. Proof: `path: packages/apps/src/meet-core/src/meet-relay-tree.test.ts` assertion `pauses a child's direct link only after relay-ok and restores it at once on relay-direct`.
- After each chunk, main still works with the new switch off: calls connect, and the RTP relay tree works as today. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/meet-core src/lib/rtc` and `cmd: pnpm --dir packages/apps exec playwright test --config playwright.live.config.mjs e2e/meet-relay-tree.spec.ts e2e/meet-adhoc-two-users.spec.ts`.

## Chunks

### Chunk A: wire format, channels and pacing (#2631)

- **id:** `chunk-a-wire`
- **Skill:** workspace
- **Inputs:** `meet` channel and reserved id 2 — `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:8`; raw-limit frame pattern — `path: packages/apps/src/lib/rtc/session/meet-relay-frames.ts:14`; spike wire and pacing — branch `spike/meet-datachannel-frames`, `client/wire.js`, `client/link-out.js`
- **Done when:**
  - `src/lib/rtc/frames/frames-wire.ts` builds and parses the 32-byte header and the `vctl` messages, with every drop rule of the spec.
  - `frames-reassembler.ts` keeps at most 8 incomplete frames per stream with a 1 s TTL.
  - `frames-link-out.ts` paces by `bufferedAmount` with the T2/T1/T0 rule and key-skip.
  - `frames-cap` is built and parsed in `meet-relay-frames.ts`' pattern, and routed like relay frames.
  - `frames-channels.ts` opens `vdelta`/`vkey`/`vctl` only after both sides sent `frames-cap {ok: true}`.
  - All values are in `FRAMES_TUNING`.
  - Every AC of #2631 holds.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames src/lib/rtc/session/meet-data-channel.test.ts`
- **Parallel with:** `chunk-d-switch-api`

### Chunk B: capture and encode (#2632)

- **id:** `chunk-b-encode`
- **Skill:** workspace
- **Inputs:** phase 1 capture table on #2567 (MSTP main thread in Chrome, in a worker in Safari, hidden video in Firefox); spike `client/capture.js`, `client/encoder.js`
- **Done when:**
  - `frames-capture.ts` picks a path by feature detection.
  - `frames-codec-worker.ts` runs one `VideoEncoder` per stream with `L1T3`, realtime mode, 300 ms keyframe coalescing and the keyframe re-ask.
  - The encoder warms at 4 viewers.
  - Encode time p50/p90 is exposed.
  - There are no `VideoFrame` leaks over 1,000 frames with a fake encoder.
  - Every AC of #2632 holds.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames/frames-capture.test.ts src/lib/rtc/frames/frames-encoder.test.ts`
- **Parallel with:** `chunk-c-decode`, `chunk-d-switch-api`

### Chunk C: receive, decode and render (#2633)

- **id:** `chunk-c-decode`
- **Skill:** workspace
- **Inputs:** child track swap — `path: packages/apps/src/meet-core/src/meet-relay-child.ts:112`; phase 1 render table on #2567; spike `client/receiver.js`, `client/render.js`
- **Done when:**
  - `frames-receiver.ts` orders frames and applies the decodability and loss rules.
  - The codec worker decodes with an allow-listed config.
  - `frames-render.ts` yields a `MediaStreamTrack` through MSTG, VTG in a worker, or canvas `captureStream()`.
  - There are no frame leaks over 1,000 frames.
  - Every AC of #2633 holds.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames/frames-receiver.test.ts src/lib/rtc/frames/frames-render.test.ts`
- **Parallel with:** `chunk-b-encode`, `chunk-d-switch-api`

### Chunk D: switch in the API (#2634)

- **id:** `chunk-d-switch-api`
- **Skill:** api
- **Inputs:** stored flag and join limits — `path: packages/api/app/Services/Rtc/RtcSettingsService.php:61`, `path: packages/api/app/Services/Rtc/RtcSettingsService.php:149`; client limits — `path: packages/apps/src/lib/rtc/signaling/http-client.ts:45`
- **Done when:**
  - `meet_video_frames` exists, defaults to false, and is read and written through the admin RTC state.
  - The join result carries `rtc.limits.videoFrames`, true only while `meet_relay_tree` is also true.
  - OpenAPI comes first, with a failing feature test.
  - The client reads `videoFrames`, defaulting to false.
- **Verify with:** `php scripts/done-gate.php` in `packages/api` (or the CI shards), and `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-video-sender.test.ts`
- **Parallel with:** `chunk-a-wire`, `chunk-b-encode`, `chunk-c-decode`

### Chunk E: frames carrier in the relay tree (#2634)

- **id:** `chunk-e-relay-carrier`
- **Skill:** workspace
- **Inputs:** planner budget — `path: packages/apps/src/meet-core/src/meet-relay-plan.ts:194`; relay forward — `path: packages/apps/src/meet-core/src/meet-relay-forward.ts:171`; make before break — `path: packages/apps/src/meet-core/src/meet-relay-tree.ts:155`; session gate — `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:454`
- **Done when:**
  - `MeetRelayTree` runs a frames carrier when `limits.videoFrames` is true and the sender passes the encode gate; otherwise it runs the RTP slot carrier as today.
  - In frames mode:
    - the planner counts the frame stream bitrate per link;
    - the sender sends frames to relays and direct frame viewers;
    - relays copy pieces and rewrite only the stream index byte;
    - children accept only the stream their named relay announced for S;
    - direct video is paused after `relay-ok` and restored on `relay-direct`;
    - frames continue for 2 s after the tree ends.
  - The 6-person e2e of #2634 is green, and the relay tree e2e with the switch off is unchanged.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-relay-tree.test.ts src/meet-core/src/meet-relay-plan.test.ts src/meet-core/src/meet-rtc-session.test.ts` and `pnpm --dir packages/apps exec playwright test --config playwright.live.config.mjs e2e/meet-video-frames.spec.ts e2e/meet-relay-tree.spec.ts`
- **Parallel with:** `chunk-f-admin-row`

### Chunk F: admin row (#2634)

- **id:** `chunk-f-admin-row`
- **Skill:** apps-ui
- **Inputs:** existing row — `path: packages/apps/src/admin-core/src/admin-realtime-collaboration-pane.tsx:144`
- **Done when:** the row Wouter approved exists, greyed out while "Pass video on in large calls" is off, and saves `meet_video_frames`. Light and dark screenshots are on the PR, and Wouter said OK.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/admin-core`
- **Parallel with:** `chunk-e-relay-carrier`

### Chunk G: recovery (#2635)

- **id:** `chunk-g-recovery`
- **Skill:** workspace
- **Inputs:** spike loss, slow child and relay-pause results on #2567; spike test hooks `setLoss`, `setRate`, `cut` in `client/main.js`
- **Done when:**
  - Keyframe requests travel child → relay → sender with a 500 ms throttle per hop, plus the encoder's 300 ms coalescing.
  - A child below T0 for 3 s moves to the small rung or direct video.
  - The development-only hooks exist.
  - The loss, slow-child and relay-pause e2e meets #2635's numbers.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames src/meet-core/src/meet-relay-tree.test.ts` and `pnpm --dir packages/apps exec playwright test --config playwright.live.config.mjs e2e/meet-video-frames-recovery.spec.ts`
- **Parallel with:** `chunk-h-lip-sync`, `chunk-i-codec`

### Chunk H: lip sync (#2636)

- **id:** `chunk-h-lip-sync`
- **Skill:** workspace
- **Inputs:** spike `client/receiver.js` target rule and `client/main.js` `jitterBufferTarget`; delay probe — `path: packages/apps/e2e/helpers/meet-latency.ts:1`
- **Done when:**
  - `frames-clock.ts` estimates the offset.
  - `frames-sync.ts` computes the target with the output delay correction and the 10 ms/s slew.
  - The audio `jitterBufferTarget` is raised where it exists.
  - A Chrome, Safari and Firefox run shows video and audio within ±30 ms, posted on the PR.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames/frames-clock.test.ts src/lib/rtc/frames/frames-sync.test.ts`
- **Parallel with:** `chunk-g-recovery`, `chunk-i-codec`

### Chunk I: codec choice (#2637)

- **id:** `chunk-i-codec`
- **Skill:** workspace
- **Inputs:** `mediaCapabilities`, encode-cost and per-browser quality tables in the #2567 report
- **Done when:**
  - `frames-codec-choice.ts` builds `dec` from `decodingInfo`, and picks AV1 > VP9 > VP8 over every receiver of a sender's frames.
  - The encode quality test (400 and 900 kbps) leaves out a codec below 35 dB, and ranks the rest by their score at the stream's target. The default order breaks ties within 1 dB.
  - It applies the 40%-of-interval encode gate with step-down to 640×360 and then to the RTP tree.
  - It remembers cost per device, and applies the 60 s and 30 s hysteresis.
  - A codec switch happens at a keyframe.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames/frames-codec-choice.test.ts`
- **Parallel with:** `chunk-g-recovery`, `chunk-h-lip-sync`

### Chunk J: small rung (#2638)

- **id:** `chunk-j-small-rung`
- **Skill:** workspace
- **Inputs:** view hints per link — `path: packages/apps/src/meet-core/src/meet-video-hints.ts:117`
- **Done when:**
  - A 320×180 stream is encoded only while wanted.
  - A receiver asks for it from its view hint or a link below T0.
  - Each link carries one rung per receiver, and relays get the union of their children's rungs.
  - A rung switch happens at a keyframe.
  - The extra CPU is posted on the PR.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames src/meet-core/src/meet-relay-tree.test.ts`
- **Parallel with:** none

### Chunk K: screen share (#2639)

- **id:** `chunk-k-share`
- **Skill:** workspace
- **Inputs:** share target (720p or the ceiling, never up; 8 fps, 4 in low-data mode) — `path: packages/apps/src/meet-core/src/meet-video-sender.ts:100`, `path: packages/apps/src/meet-core/src/meet-video-sender.ts:106`
- **Done when:**
  - A share is its own `kind: "share"` stream with the share rung and a 3 s stall rule.
  - The OCR legibility check from #2462 passes.
  - Delay and CPU at 10 people are posted on the PR.
- **Verify with:** `pnpm --dir packages/apps exec playwright test --config playwright.live.config.mjs e2e/meet-video-frames-share.spec.ts`
- **Parallel with:** none

### Chunk L: real devices and tuning (#2640)

- **id:** `chunk-l-gate`
- **Skill:** testing
- **Inputs:** the spike harness and probe (`measure.mjs`, `safari.mjs`, `probe/probe.html`) on branch `spike/meet-datachannel-frames`; the phone steps in the #2567 notes
- **Done when:**
  - The one-Mac runs at 10 and 12 people and the device runs (iPhone, a named low-end Android phone, real Safari, Firefox, and a real call of 7–8) are posted on the Epic and stored as `measurements-2640.md` in this folder.
  - `FRAMES_TUNING` and the relay rules are reviewed against them, and the VP9 answer is posted.
- **Verify with:** checklist in #2640
- **Parallel with:** none

**Chunk V: cross-chunk verify.** A read-only verifier subagent, with the prompt from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md), runs after E and again after K. Done when the verifier says `PASS` or `PASS_WITH_NITS` and the parent ran [done-checklist](../../skills/developer/done-checklist.md).

## Test plan

- [ ] API: OpenAPI → failing feature test for `videoFrames` (off by default; on only with the relay tree switch) → implement → done gate.
- [ ] Pure modules (wire, reassembler, link-out, receiver order, clock, sync target, codec choice): Vitest with fakes for channels, encoders and decoders.
- [ ] Workers: Vitest with a fake worker boundary; frame leak tests over 1,000 frames.
- [ ] Browser e2e (Chromium, live config):
  - 6 people steady;
  - loss, slow child and relay pause;
  - switch off;
  - an old client on one link;
  - share legibility.
- [ ] Real Safari through safaridriver as viewer, relay and speaker (spike `safari.mjs`), and Firefox as viewer and speaker.
- [ ] Measurement runs on battery or AC, recorded as in the spike.

## Doc updates (only if user wants)

- `packages/apps/src/lib/rtc/README.md`: a section on the frames module.
- `docs/realtime-capacity.md`: frames numbers after chunk L.
