# Meet video passed on as encoded frames over the data channel

Derived from [spec.md](./spec.md). Chunk layout for Epic #2630, slices #2631–#2640. Each chunk names its Task.

## Goal

When the relay tree kicks in for a sender, the sender encodes its camera (and later its share) once with WebCodecs. Direct viewers and relays get the encoded bytes over three negotiated data channels per link, and relays copy them on to their children without an encode. Each link paces itself by dropping temporal layers. Viewers decode in a worker, render into a track that replaces the sender's video in the tile, and show each frame in step with the sender's WebRTC audio. Codec per sender: VP9 when every receiver decodes it power-efficiently, the sender is Chromium or WebKit, and it can encode in time; otherwise VP8. AV1 is skipped for now. There is no admin setting: frames replace the re-encode method, and are on for edge and development builds first and for releases after the edge-build gate (#2640). Lip sync within ±30 ms in every browser is a release blocker. Details: [spec.md](./spec.md).

## Budget

Draws from Epic #2630 under Goal WeGotWorkspace/Product#77, milestone 19 step 6.

It displaces:
- the hybrid #2566, which closes as not planned once chunk E lands (decided);
- the encoded-transform share #2564, which closes as not planned (decided; replaced by chunk K);
- #2565 (default-on of the re-encode tree), which closes as not planned at release (decided).

It does not displace:
- the RTP relay tree (#2562, #2563, #2602). It stays the fallback for senders that cannot encode frames, and the path for beta and stable installs until release.
- the room cap rule of #2627/#2628 before release. At release its switch link goes and the cap becomes a plain default of 12 (decided, chunk L).

#2629 (peer forwarding instead of TURN) waits for chunks E and G.

## Non-goals

- Audio over the data channel, a second relay level, H.264 on this path, sending two codecs at once.
- Phones as relays, a room cap above 12, any admin setting for this path.
- Any change while a sender has 4 or fewer viewers showing it.

## What exists

- The Meet data channel is negotiated with id 1, ordered and reliable. Id 2 is reserved for a future unreliable channel and not opened, which the frames path uses for `vdelta`. `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:8`, `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:10`, `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:174`
- The data channel already carries binary chat frames in 16 KiB chunks with an 8-byte header (message id, chunk index, chunk count). That header has no layer, ref or capture time, so video gets its own format. `path: packages/apps/src/lib/rtc/session/data-channel-frames.ts:1`, `path: packages/apps/src/lib/rtc/session/data-channel-frames.ts:16`
- Relay frames (`relay-cap`, `relay-plan`, `relay-via`, `relay-ok`, `relay-direct`, …) have raw size limits checked before parsing; `frames-cap` follows the same pattern. `path: packages/apps/src/lib/rtc/session/meet-relay-frames.ts:14`, `path: packages/apps/src/lib/rtc/session/meet-relay-frames.ts:148`
- `MeetRtcSession` routes relay frames to the relay tree and starts it only when `limits.relayTree` is true. `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:241`, `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:454`
- The planner holds every tuning value in `MEET_RELAY_TUNING` (K = 4, R = 2, F = 6, uplift 1.5 Mbps, 1 s stall, 30 s hold, 8 cores). Its budget check counts `upliftBps` per relay, which frames mode replaces with the frame stream's bitrate. `path: packages/apps/src/meet-core/src/meet-relay-plan.ts:11`, `path: packages/apps/src/meet-core/src/meet-relay-plan.ts:169`, `path: packages/apps/src/meet-core/src/meet-relay-plan.ts:194`
- The relay forwards today by putting the received track on a relay slot (`replaceTrack`), which the browser re-encodes per child. `path: packages/apps/src/meet-core/src/meet-relay-forward.ts:171`
- The child swaps the track inside the sender's remote stream and swaps back on a 1 s stall; the frames receiver reuses that swap. `path: packages/apps/src/meet-core/src/meet-relay-child.ts:112`, `path: packages/apps/src/meet-core/src/meet-relay-child.ts:121`
- The sender pauses a child's direct link only after `relay-ok`. `path: packages/apps/src/meet-core/src/meet-relay-tree.ts:155`
- Relay eligibility (fine pointer, cores) is read in one place. `path: packages/apps/src/meet-core/src/meet-relay-stats.ts:89`, `path: packages/apps/src/meet-core/src/meet-relay-stats.ts:96`
- The relay tree switch is a stored RTC flag, served in the join result as `rtc.limits.relayTree`, and read by the client. `path: packages/api/app/Services/Settings/SettingKeys.php:66`, `path: packages/api/app/Services/Rtc/RtcSettingsService.php:64`, `path: packages/api/app/Services/Rtc/RtcSettingsService.php:167`, `path: packages/api/app/Services/Meet/MeetSignalingService.php:143`, `path: packages/apps/src/lib/rtc/signaling/http-client.ts:45`
- The room cap is worked out in one place, from the stored relay tree flag (`relayTree()`): 12 with it, else 8 (#2628, `MEET_MAX_PEERS_WITH_RELAY_TREE` / `MEET_MAX_PEERS_WITHOUT_RELAY_TREE`). `path: packages/api/app/Services/Rtc/RtcSettingsService.php:103`
- The API knows its installed version, and the version order knows edge builds (`X.Y.Z-edge.N`), so the server can tell an edge build from a release. `path: packages/api/app/Support/AppVersion.php:13`, `path: packages/api/app/Support/ReleaseVersion.php:84`
- Edge builds are every merge to main, versioned `<next patch>-edge.<run>`. `path: .github/workflows/edge.yml:36`
- The admin RTC pane has the "Pass video on in large calls" row. `path: packages/apps/src/admin-core/src/admin-realtime-collaboration-pane.tsx:110`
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

Considered: the existing relay tree (#2562) is kept as planner, trust model and fallback, and gets a second carrier (frames) next to its RTP relay slot, instead of a second tree. Alternatives:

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
- **Trusting `mediaCapabilities.encodingInfo().powerEfficient`**: rejected. Firefox even claims a power-efficient AV1 encode that is software. The sender measures its own encode time instead.
- **AV1 > VP9 > VP8 (the first decision)**: replaced by Wouter on 2026-12-07 with VP9 + VP8 only. AV1 wins at low rates and for Firefox senders, but it encodes in software everywhere, Safari's AV1 encoder is broken, and Firefox has no AV1 layers. It stays a later step; codec id 2 is reserved.
- **A per-device encode quality test that ranks codecs**: rejected. It was proposed while AV1 was in the list, to catch Safari's broken AV1 and Firefox's weak VP9. With VP9 and VP8 only, one engine list in the tuning object does the job (Chromium and WebKit send VP9), and the test would cost a CPU burst per device. A later AV1 step may bring it back.
- **Dual encode (VP9 + VP8) for mixed rooms**: deferred. A second full encode costs about 100 ms/s on a Mac and is expensive on a phone. The sender drops to VP8 instead (Epic open question 5).
- **Periodic keyframes**: rejected. A 40 KB keyframe goes to every link at once. Keyframes come on request only, coalesced per hop.
- **One stream, no second rung**: rejected. One stream only thins to a quarter of its frame rate, and a small tile would decode 540p for nothing.
- **An admin switch for frames (as in #2562)**: rejected by Wouter. Frames replace the re-encode method; an admin should not have to find a switch. Validation happens on edge builds instead.
- **A client-only flag or a build-time constant in the app**: rejected. The server already knows whether it is an edge build, and one server-side gate also drives the room cap: the cap reads the effective relay tree (stored switch or frames on).
- **Holding every release until frames pass**: rejected. Edge builds come from main, so a gate in code lets betas and stables ship other work while frames stay edge-only.

## Affected packages

- packages/apps
- packages/api

## Dependencies

1. Chunk A (wire, #2631) and chunk D (rollout gate in the API, the API half of #2634) have no dependencies.
2. Chunk B (encode, #2632) and chunk C (decode, #2633) need A for the stream announce and run in parallel.
3. Chunk E (relay carrier and wiring, the client half of #2634) needs A, B, C and D.
4. Chunks G (recovery, #2635), H (lip sync, #2636) and I (codec choice, #2637) need E and run in parallel. H needs only C to start its pure parts.
5. Chunk J (small rung, #2638) needs E and I.
6. Chunk K (share, #2639) needs E, G and I.
7. Chunk L (edge-build gate and release, #2640) needs E to K.

## Open decisions

None — every choice is made. The old switch and the cap were the last question; Wouter decided on 2026-12-07 that both go at release (chunk L). The values in the tuning object stay open for retuning in chunk L, which is its job.

## Removed since previous revision

- Chunk F (admin row, #2634): removed. Wouter decided there is no admin setting for frames; the release step (flip the constant, remove the old switch row) moved into chunk L.
- renamed `Chunk D: switch in the API (#2634)` → `Chunk D: rollout gate in the API (#2634)`.
- renamed `Chunk L: real devices and tuning (#2640)` → `Chunk L: edge-build gate and release (#2640)`.
- renamed `Chunk D: rollout gate in the API (#2634)` → `Chunk D: rollout gate in the API (#2634, API half)`, and `Chunk E: frames carrier in the relay tree (#2634)` → `Chunk E: frames carrier in the relay tree (#2634, client half)`. Both chunks deliver #2634, so the headings now say which half.

## Invariants

- Chat and view frames parse as before, and `frames-cap` never reaches chat. A wrong router change shows a capability frame as a chat line or drops chat. Proof: `path: packages/apps/src/lib/rtc/session/meet-data-channel.test.ts` assertion `ignores reserved and unknown types`; `path: packages/apps/src/lib/rtc/session/meet-data-channel.test.ts` assertion `does not treat a view frame as chat`.
- Where frames are off, a link opens only the `meet` channel. A wrong channel setup opens id 2 on every call, and an old client gets data on a stream it never created. Proof: `path: packages/apps/src/lib/rtc/session/meet-data-channel.test.ts` assertion `creates the negotiated meet channel and does not open id 2`.
- Where neither frames nor the relay tree switch are on (a release before chunk L), nothing of the tree runs. A wrong gate starts frames on a stable install. Proof: `path: packages/apps/src/meet-core/src/meet-rtc-session.test.ts` assertion `drops relay frames when no relay tree runs (switch off)`.
- A release install serves the relay tree off by default, and frames off until chunk L. A wrong gate turns frames on for every stable install. Proof: `path: packages/api/tests/Feature/Meet/MeetJoinHardeningTest.php` assertion `test_join_serves_the_relay_tree_switch_off_by_default`.
- The RTP tree keeps its rules for senders without frames. A wrong budget change in frames mode moves RTP relays too. Proof: `path: packages/apps/src/meet-core/src/meet-relay-plan.test.ts` assertion `plans nothing with K or fewer viewers showing the camera`; `path: packages/apps/src/meet-core/src/meet-relay-plan.test.ts` assertion `plans two relays with the lowest ids and spreads the children over them`.
- A viewer's direct video is paused only after it confirmed the other carrier. A wrong order leaves a viewer with no picture during the swap. Proof: `path: packages/apps/src/meet-core/src/meet-relay-tree.test.ts` assertion `pauses a child's direct link only after relay-ok and restores it at once on relay-direct`.
- After each chunk, main still works where frames are off: calls connect, and the RTP relay tree works as today. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/meet-core src/lib/rtc` and `cmd: pnpm --dir packages/apps exec playwright test --config playwright.live.config.mjs e2e/meet-relay-tree.spec.ts e2e/meet-adhoc-two-users.spec.ts`.

## Chunks

### Chunk A: wire format, channels and pacing (#2631)

- **id:** `chunk-a-wire`
- **Skill:** workspace
- **Inputs:** `meet` channel and reserved id 2 — `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:8`; raw-limit frame pattern — `path: packages/apps/src/lib/rtc/session/meet-relay-frames.ts:14`; spike wire and pacing — branch `spike/meet-datachannel-frames`, `client/wire.js`, `client/link-out.js`
- **Done when:**
  - `src/lib/rtc/frames/frames-wire.ts` builds and parses the 32-byte header and the `vctl` messages, with every drop rule of the spec, including a message over 16 KB and a declared frame length over 1 MB or over what the piece count can carry.
  - The reassembler allocates a frame buffer only after every header check passed; a unit test sends a header that declares 4 GB and shows nothing is allocated.
  - `frames-reassembler.ts` keeps at most 8 incomplete frames per stream with a 1 s TTL.
  - `frames-link-out.ts` paces by `bufferedAmount` with the T2/T1/T0 rule and key-skip.
  - A new per-link sender sends the retained latest keyframe before any delta, or asks upstream and holds deltas until a keyframe went out.
  - `frames-cap` is built and parsed in `meet-relay-frames.ts`' pattern, and routed like relay frames.
  - `frames-channels.ts` opens `vdelta`/`vkey`/`vctl` only after both sides sent `frames-cap {ok: true}`.
  - All values are in `FRAMES_TUNING`.
  - Every AC of #2631 holds.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames src/lib/rtc/session/meet-data-channel.test.ts`
- **Parallel with:** `chunk-d-rollout-gate`

### Chunk B: capture and encode (#2632)

- **id:** `chunk-b-encode`
- **Skill:** workspace
- **Inputs:** phase 1 capture table on #2567 (MSTP main thread in Chrome, in a worker in Safari, hidden video in Firefox); spike `client/capture.js`, `client/encoder.js`
- **Done when:**
  - `frames-capture.ts` picks a path by feature detection. The Safari worker path transfers a `track.clone()`; the original track stays on the page for the preview and the direct sender.
  - `frames-encoder.ts` runs one `VideoEncoder` per stream with `L1T3`, realtime mode, 300 ms keyframe coalescing and the keyframe re-ask. `frames-encode-host.ts` is the encode half of the one codec worker per call (`frames-codec-worker.ts`, which chunk E mounts with the decode half of chunk C); `frames-encode-client.ts` is its page side.
  - The encoder warms at 4 viewers: `shouldWarmFramesEncoder`, which chunk E calls before the tree kicks in.
  - Encode time p50/p90 is exposed.
  - There are no `VideoFrame` leaks over 1,000 frames with a fake encoder.
  - Every AC of #2632 holds.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames/frames-capture.test.ts src/lib/rtc/frames/frames-encoder.test.ts src/lib/rtc/frames/frames-encode.test.ts`
- **Parallel with:** `chunk-c-decode`, `chunk-d-rollout-gate`

### Chunk C: receive, decode and render (#2633)

- **id:** `chunk-c-decode`
- **Skill:** workspace
- **Inputs:** child track swap — `path: packages/apps/src/meet-core/src/meet-relay-child.ts:112`; phase 1 render table on #2567; spike `client/receiver.js`, `client/render.js`
- **Done when:**
  - `frames-receiver.ts` orders frames and applies the decodability and loss rules. With no decoded keyframe for an announced stream, it sends `{t: "key", idx}` at once (then under the 500 ms throttle).
  - The codec worker decodes with an allow-listed config.
  - `frames-render.ts` yields a `MediaStreamTrack` through MSTG, VTG in a worker, or canvas `captureStream()`.
  - There are no frame leaks over 1,000 frames.
  - Every AC of #2633 holds.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/frames/frames-receiver.test.ts src/lib/rtc/frames/frames-render.test.ts`
- **Parallel with:** `chunk-b-encode`, `chunk-d-rollout-gate`

### Chunk D: rollout gate in the API (#2634, API half)

- **id:** `chunk-d-rollout-gate`
- **Skill:** api
- **Inputs:** installed version and edge order — `path: packages/api/app/Support/AppVersion.php:13`, `path: packages/api/app/Support/ReleaseVersion.php:84`; join limits and cap — `path: packages/api/app/Services/Rtc/RtcSettingsService.php:103`, `path: packages/api/app/Services/Rtc/RtcSettingsService.php:167`; client limits — `path: packages/apps/src/lib/rtc/signaling/http-client.ts:45`
- **Done when:**
  - The join result carries `rtc.limits.videoFrames`: true on an edge or development build, or when the released constant is true (false in this chunk). There is no stored setting.
  - OpenAPI comes first, with failing feature tests for an edge version, a release version and a development build.
  - The client reads `videoFrames`, defaulting to false.
  - `relayTree` is served true wherever `videoFrames` is true.
  - The cap reads the effective relay tree: `meetMaxPeersLimit` uses (stored `meet_relay_tree` or `videoFrames`) instead of the stored flag alone, so edge and development builds get 12 at once (decided by Wouter). A feature test covers an edge version with the switch off: `maxPeers` is 12. A release version with the switch off still gets 8.
- **Verify with:** `php scripts/done-gate.php` in `packages/api` (or the CI shards), and `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-video-sender.test.ts src/admin-core`
- **Parallel with:** `chunk-a-wire`, `chunk-b-encode`, `chunk-c-decode`

### Chunk E: frames carrier in the relay tree (#2634, client half)

- **id:** `chunk-e-relay-carrier`
- **Skill:** workspace
- **Inputs:** planner budget — `path: packages/apps/src/meet-core/src/meet-relay-plan.ts:194`; relay forward — `path: packages/apps/src/meet-core/src/meet-relay-forward.ts:171`; make before break — `path: packages/apps/src/meet-core/src/meet-relay-tree.ts:155`; session gate — `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:454`
- **Done when:**
  - `MeetRelayTree` runs a frames carrier when `limits.videoFrames` is true and the sender passes the encode gate; otherwise it runs the RTP slot carrier as today (where the tree runs).
  - In frames mode:
    - the planner counts the frame stream bitrate per link;
    - the sender sends frames to relays and direct frame viewers;
    - relays copy pieces and rewrite only the stream index byte;
    - children accept only the stream their named relay announced for S;
    - direct video is paused after `relay-ok` and restored on `relay-direct`;
    - frames continue for 2 s after the tree ends.
  - The 6-person e2e of #2634 is green on a development build, and the relay tree e2e on a release-like build (frames off) is unchanged.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-relay-tree.test.ts src/meet-core/src/meet-relay-plan.test.ts src/meet-core/src/meet-rtc-session.test.ts` and `pnpm --dir packages/apps exec playwright test --config playwright.live.config.mjs e2e/meet-video-frames.spec.ts e2e/meet-relay-tree.spec.ts`
- **Parallel with:** none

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
- **Inputs:** `mediaCapabilities`, encode-cost and per-browser quality tables in the #2567 report; Wouter's decision of 2026-12-07 (VP9 + VP8 only)
- **Done when:**
  - `frames-codec-choice.ts` builds `dec` from `decodingInfo`, and picks VP9 when every receiver of a sender's frames lists it and the sender's engine is on the VP9 list; otherwise VP8.
  - The pick walks an ordered codec list, so AV1 can be added later as data.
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
- **Inputs:** share target (720p or the ceiling, never up; 8 fps, 4 in low-data mode) — `path: packages/apps/src/meet-core/src/meet-video-sender.ts:100`, `path: packages/apps/src/meet-core/src/meet-video-sender.ts:106`; the camera planner plans nothing while sharing — `path: packages/apps/src/meet-core/src/meet-relay-plan.ts:174`; a presenter does not relay — `path: packages/apps/src/meet-core/src/meet-relay-tree.ts:196`
- **Done when:**
  - A share is its own `kind: "share"` stream with the share rung and a 3 s stall rule.
  - A separate share plan runs only while a share is live, over the presenter's viewers with `view.on` (the share audience), with the camera planner's K, R, F, eligibility, stickiness, holds and budget. The camera tree still ends when the share starts.
  - The OCR legibility check from #2462 passes.
  - Delay and CPU at 10 people are posted on the PR.
- **Verify with:** `pnpm --dir packages/apps exec playwright test --config playwright.live.config.mjs e2e/meet-video-frames-share.spec.ts`
- **Parallel with:** none

### Chunk L: edge-build gate and release (#2640)

- **id:** `chunk-l-gate`
- **Skill:** testing
- **Inputs:** the spike harness and probe (`measure.mjs`, `safari.mjs`, `probe/probe.html`) on branch `spike/meet-datachannel-frames`; the phone steps in the #2567 notes
- **Done when:**
  - The one-Mac runs at 10 and 12 people and the device runs (iPhone, a named low-end Android phone, real Safari, Firefox, and a real call of 7–8) are posted on the Epic and stored as `measurements-2640.md` in this folder.
  - The per-browser audio output corrections are measured and stored.
  - `FRAMES_TUNING` and the relay rules are reviewed against them, and the VP9 answer is posted.
  - The release bar of #2640 holds: ±30 ms lip sync everywhere, 120 ms p95, 0 freezes steady, and Wouter's OK.
  - Then, in one change: the released constant is set to true; the "Pass video on in large calls" row, `meet_relay_tree` and the join result's `relayTree` are removed; the cap becomes a plain default of 12 with no switch link ("People per call" no longer greys out 12); OpenAPI, `docs/realtime-capacity.md` and the Meet app description match; #2565 is closed.
- **Verify with:** checklist in #2640, and for the release change `php scripts/done-gate.php` in `packages/api` plus `pnpm --dir packages/apps exec vitest run src/admin-core src/meet-core`
- **Parallel with:** none

**Chunk V: cross-chunk verify.** A read-only verifier subagent, with the prompt from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md), runs after E and again after K. Done when the verifier says `PASS` or `PASS_WITH_NITS` and the parent ran [done-checklist](../../skills/developer/done-checklist.md).

## Test plan

- [ ] API: OpenAPI → failing feature tests for `videoFrames` (on for edge and development builds, off for releases until the constant flips) → implement → done gate.
- [ ] Pure modules (wire, reassembler, link-out, receiver order, clock, sync target, codec choice): Vitest with fakes for channels, encoders and decoders.
- [ ] Workers: Vitest with a fake worker boundary; frame leak tests over 1,000 frames.
- [ ] Browser e2e (Chromium, live config):
  - 6 people steady;
  - loss, slow child and relay pause;
  - frames off (release-like build);
  - an old client on one link;
  - share legibility.
- [ ] Real Safari through safaridriver as viewer, relay and speaker (spike `safari.mjs`), and Firefox as viewer and speaker.
- [ ] Measurement runs on battery or AC, recorded as in the spike.
- [ ] Lip sync with the barcode + beep probe in every browser, direct and relayed, as a release blocker.

## Doc updates (only if user wants)

- `packages/apps/src/lib/rtc/README.md`: a section on the frames module.
- `docs/realtime-capacity.md`: frames numbers after chunk L.
