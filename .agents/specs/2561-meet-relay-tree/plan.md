# Meet relay tree for a much-viewed sender

Derived from [spec.md](./spec.md). Chunk layout for the first Task, "camera relay tree behind an admin switch". The later Tasks (share, encoded share, default on) get their own chunks when they start.

## Goal

A sender that more than four people show sends one uplifted stream to each of up to two desktop relays. Each relay re-encodes it per child from that child's view hint. Audio stays direct, there is one level only, and children fall back to direct video when a relay stalls or leaves. All of it sits behind an admin RTC switch that is off by default. Details: [spec.md](./spec.md).

## Budget

Draws from a new Epic under Goal WeGotWorkspace/Product#77 (proposed in [tasks.md](./tasks.md)), next to Epic #2461, whose view hints it builds on. It displaces nothing in flight:

- #2462, #2463 and #2464 are on main;
- #2465 (UI) does not touch the send path;
- #2466 (real devices) is the gate for the "default on" Task, not for this build.

## Non-goals

- SFU, two-level trees, relayed audio, phones or TURN pairs as relays.
- Screen share through the tree and encoded-frame forwarding (later Tasks).
- Turning the switch on by default (later Task, gated on #2466).
- Any change to view hints, the tile limit, or the share target.

## What exists

- Every media link carries one audio and one video send slot. Turning a track on later fills the slot with `replaceTrack`, and the mesh only renegotiates from the initiator side. `path: packages/apps/src/lib/rtc/session/media-send-slots.ts:1`, `path: packages/apps/src/lib/rtc/session/media-send-slots.ts:25`
- `mediaSenderFor` returns the sender with a live track of that kind, or else an empty send slot. A relay slot would be picked as an empty video slot unless excluded. `path: packages/apps/src/lib/rtc/session/media-send-slots.ts:52`
- `ontrack` adds every incoming track to the person's remote stream, so a relay slot's track would land in the sender's tile unless filtered. `path: packages/apps/src/lib/rtc/session/bindings.ts:24`
- `restartPeerIce` already makes a second offer on the live connection: `restartIce()`, then `createOffer({ iceRestart: true })` on the same peer connection, from the initiator only. A one-time re-offer to add the relay slot uses that path without `iceRestart`. The answerer applies a later offer on the current connection with `acceptMeshOffer`. (`mesh-peer-dialer.ts` `restartWithRelay` replaces the connection instead, so it is not used.) `path: packages/apps/src/lib/rtc/session/mesh-connectivity.ts:190`, `path: packages/apps/src/lib/rtc/session/mesh-sdp-exchange.ts:60`
- `applyPeerVideoSenders` applies parameters to every video sender with a track, so it would overwrite the relay slot's per-child parameters unless the slot is skipped. `path: packages/apps/src/meet-core/src/meet-video-sender.ts:236`
- `applyMeetSendEncodings` applies per link: today's profile from peer count, admin, relay and low data, then that link's view hint, with the featured exception through `hintPeerCount`. `path: packages/apps/src/meet-core/src/meet-send-encoding.ts:53`
- `hintEncodingForView(view, ceiling)` maps a view onto a rung, bitrate and frame rate within a ceiling. The relay uses the same function per child. `path: packages/apps/src/meet-core/src/meet-video-hints.ts:118`, `path: packages/apps/src/meet-core/src/meet-video-hints.ts:131`
- The Meet data channel parses `view` frames with a raw size limit before `JSON.parse`, and the chat parser ignores every other type. Relay frames follow that pattern. `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:115`, `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:139`
- `MeetRtcSession.handleMeetData` applies `view` frames and passes everything else to the caller's router. Relay frames get handled in the same place. Encoding changes are coalesced through `scheduleEncodingRefresh`. `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:174`, `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:234`
- `selectedPairIsRelay(pc)` tells whether a link runs over TURN. `path: packages/apps/src/lib/rtc/stats.ts:17`
- RTC admin flags are stored settings read with `storedFlag`, such as `RTC_FORCE_RELAY`. `path: packages/api/app/Services/Rtc/RtcSettingsService.php:56`, `path: packages/api/app/Services/Settings/SettingKeys.php:60`
- The Meet join result carries `rtc.limits` (`maxPeers`, `maxVideoProfile`, `maxVideoProfileRelay`), and the client reads it into its video limits. `path: packages/api/app/Services/Meet/MeetSignalingService.php:213`, `path: packages/apps/src/lib/rtc/signaling/http-client.ts:40`, `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:379`
- Both the admin RTC schema and the signaling schema exist in OpenAPI. `path: packages/api/openapi/schemas/admin/rtc.json:1`, `path: packages/api/openapi/schemas/rtc/rtc-signaling.json:1`
- The admin RTC pane already has rows for the video profile limits. `path: packages/apps/src/admin-core/src/admin-realtime-collaboration-pane.tsx:144`
- #2466 (real devices) is open:

  > Measure Meet video on real phones, real Safari and a real call with 7 to 8 people — OPEN

- Spike prototype and measurements: branch `spike/meet-cascade` at commit 21505e4bb (prototype behind `localStorage["wgw.spike.meetCascade"]`), with this run log:

  > 10 people, one pinned speaker, camera. Direct: speaker 7251–7262 kbps, 56–57% CPU; viewers 270p, 21.4 dB, 55–58 ms, 0 freezes. Cascade R=2, uplift 1.5 Mbps: speaker 2685–2719 kbps, 43–45%; relays 41–58% CPU; children 371–540p, 28.7–33.5 dB, 75–82 ms, 0 freezes. R=3 at 2.5 Mbps: speaker 6084–6092 kbps for 540p, 34 dB. 15 people direct: speaker 11488 kbps, 81% CPU, 14 encodes. 15 people R=2 F=6: speaker 2755–4151 kbps, relays 50–57%, children 203–270p, 24.5–28 dB; one run of four spiralled (relays 193% and 216% CPU, 10 and 8 encodes, 145 freezes) and did not reproduce. Relay closed: children freeze 1.1–1.4 s (once 2.3 s).

## Considered

Considered: the existing per-link encoding path (`applyMeetSendEncodings` with view hints) is extended for relay links and paused children, instead of a second sender pipeline, because it already applies per connection and coalesces. Rejected alternatives:

- **A media server (SFU)**: rejected for this Epic. It breaks "media goes directly between participants", needs a server component that shared hosting cannot run, and costs server bandwidth. It stays the answer for webinars and calls well above 15.
- **R = 3, or R up to 3 above 12 viewers**: rejected. In the spike it gave the same child quality at 10 and at 15, for 1.4–2 Mbps more sender uplink and 10–20 points more sender CPU.
- **Uplift 2.5 Mbps**: rejected. Same child quality as 1.5 Mbps in the spike, for about 1.4 Mbps more sender uplink.
- **Two levels (3 × 3 tree)**: rejected. It adds a second hop of delay and generation loss and a second place to fail, and it is not needed up to 15 people with F = 6.
- **Relaying audio**: rejected. Audio is cheap and needs the lowest delay. Keeping it direct means a relay failure never cuts sound.
- **A relay slot on every link from the start (as in the spike)**: rejected. An old client, or a call with the switch off, would get an extra video track in the sender's stream. The slot is added only after both sides announce `relay-cap`, with one re-offer.
- **Finding the slot by position ("last video transceiver")**: rejected. The `mid` is exchanged in `relay-slot`, so the slot can never be confused with a share slot.
- **A separate "served via" tile state instead of swapping the track in the sender's stream**: rejected for this Task. The swap keeps every tile, mini player and picture-in-picture path unchanged. The swap lives in one module with tests.
- **Encoded-frame forwarding (no re-encode) for every camera child**: rejected for Task 1. It cannot size per child, and in the spike's micro-benchmark one child got no frames without a keyframe path. It is kept as a later Task for screen share, where everyone wants the same 720p and a re-encode costs the most.
- **Three quality lanes for camera (spike A)**: rejected. The speaker sends each relay three sizes, so the speaker's upload rose to 4.2–5.7 Mbps and its CPU to 139% at 15 people.
- **Hybrid camera forwarding (spike A)**: accepted as Task 5 (#2566), after Task 1. The relay forwards the uplift stream unchanged to children with a large tile and re-encodes only for small tiles. At 10 people large tiles got 540p at 36.7 dB instead of 270–360p at 28–32 dB, at the same speaker cost. It needs a 15-person confirmation on a quiet machine first.
- **A client-only feature flag instead of an admin switch**: rejected. An admin needs to turn it off per instance without a release, and the real-device gate is a per-instance decision.

## Affected packages

- packages/apps
- packages/api

## Dependencies

1. Chunk A (wire frames) and chunk B (admin switch, API and OpenAPI) have no dependency on each other.
2. Chunk C (relay slot) needs A (`relay-cap`, `relay-slot`).
3. Chunk D (pure planner) needs A for the frame types only; it can start with A.
4. Chunk E (relay and child runtime, session wiring) needs B, C and D.
5. Chunk F (admin toggle UI) needs B.
6. Chunk G (multi-browser e2e and measurement) needs E.

## Open decisions

None — every choice for chunks A to G is made. The values of K, R, F, uplift and the timers stay open for retuning after #2466, but that is the "default on" Task, not this one.

## Invariants

- Chat and view frames parse as before, and relay frames never reach chat. A wrong router change shows a relay frame as a chat line or drops chat. Proof: `path: packages/apps/src/lib/rtc/session/meet-data-channel.test.ts` assertion `ignores reserved and unknown types`; `path: packages/apps/src/lib/rtc/session/meet-data-channel.test.ts` assertion `does not treat a view frame as chat`.
- With the switch off, a link gets exactly today's send slots. A wrong slot change adds a third video transceiver to every call. Proof: `path: packages/apps/src/lib/rtc/session/media-send-slots.test.ts` assertion `adds both slots without a local stream and none when both kinds are sent`.
- `mediaSenderFor` still finds the camera slot after an audio-only join. A wrong exclusion makes the camera land nowhere. Proof: `path: packages/apps/src/lib/rtc/session/media-send-slots.test.ts` assertion `falls back to an empty send slot after an audio-only join`.
- View hints still apply per link without a new offer. A wrong pause rule for children renegotiates or pauses the wrong link. Proof: `path: packages/apps/src/meet-core/src/meet-send-encoding.test.ts` assertion `applies a view hint to that connection only`; `path: packages/apps/src/meet-core/src/meet-send-encoding.test.ts` assertion `applies a view hint without a new offer`.
- No uplift or relay encoding exceeds the admin ceiling. A wrong uplift sends 720p on an instance capped at 360p, or video under an `audio` ceiling. Proof: `path: packages/apps/src/meet-core/src/meet-send-encoding.test.ts` assertion `disables the camera sender when the instance ceiling is audio`.
- A camera the user switched off stays off. A wrong relay path forwards a camera that its owner turned off. Proof: `path: packages/apps/src/meet-core/src/meet-send-encoding.test.ts` assertion `keeps a camera the user switched off disabled when the encoding is applied again`.
- After each chunk, main still works with the switch off: calls connect and send video as before. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/meet-core src/lib/rtc` and `cmd: pnpm --dir packages/apps exec playwright test --config playwright.live.config.mjs e2e/meet-adhoc-two-users.spec.ts e2e/meet-audio-only-camera.spec.ts`.

## Chunks

### Chunk A: relay wire frames

- **id:** `chunk-a-relay-frames`
- **Skill:** workspace
- **Inputs:** `view` frame codec and size check — `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:115`; data routing — `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:174`
- **Done when:**
  - A new pure module `rtc-session/meet-relay-frames.ts` builds and parses `relay-cap`, `relay-slot`, `relay-plan`, `relay-via`, `relay-ok`, `relay-direct` and `relay-health` exactly as the spec table says:
    - raw byte limit before `JSON.parse`;
    - `v === 1`;
    - at most F children;
    - child views validated with the `view` rules;
    - a child id equal to the receiving relay is dropped;
    - unknown fields are dropped.
  - `handleMeetData` routes a valid relay frame to the relay tree with the remote id and connection, and never to `onMeetData`.
  - `parseMeetDcMessage` returns `null` for every relay type.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/meet-relay-frames.test.ts src/lib/rtc/session/meet-data-channel.test.ts src/meet-core/src/meet-rtc-session.test.ts`
- **Parallel with:** `chunk-b-admin-switch`, `chunk-d-planner`

### Chunk B: admin switch (API)

- **id:** `chunk-b-admin-switch`
- **Skill:** api
- **Inputs:** stored flags — `path: packages/api/app/Services/Rtc/RtcSettingsService.php:56`; join limits — `path: packages/api/app/Services/Meet/MeetSignalingService.php:213`; schemas — `path: packages/api/openapi/schemas/admin/rtc.json:1`, `path: packages/api/openapi/schemas/rtc/rtc-signaling.json:1`
- **Done when:**
  - The `meet_relay_tree` setting key exists, defaults to false, and is read and written through the admin RTC state like `forceRelay`.
  - The admin RTC state exposes `relayTree: boolean`.
  - The Meet join result carries `rtc.limits.relayTree`.
  - OpenAPI is updated first, with a failing feature test before the code.
  - The client's `HttpSignalingVideoLimits` and `videoLimitsFromJoin` read it, defaulting to false when it is missing.
- **Verify with:** `composer done-gate` in `packages/api` (or the CI shards), and `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-video-sender.test.ts`
- **Parallel with:** `chunk-a-relay-frames`, `chunk-d-planner`

### Chunk C: relay slot on the media link

- **id:** `chunk-c-relay-slot`
- **Skill:** workspace
- **Inputs:** send slots — `path: packages/apps/src/lib/rtc/session/media-send-slots.ts:25`; `ontrack` — `path: packages/apps/src/lib/rtc/session/bindings.ts:24`; re-offer on a live link — `path: packages/apps/src/lib/rtc/session/mesh-connectivity.ts:190`; video sender apply — `path: packages/apps/src/meet-core/src/meet-video-sender.ts:236`
- **Done when:**
  - Once both sides of a link have sent `relay-cap`, the initiator:
    - adds one `sendrecv` video transceiver with stream id `wgw-relay`;
    - makes one re-offer, without an ICE restart;
    - sends `relay-slot {mid}`.
  - Neither side adds a slot when either side never sends `relay-cap`.
  - `relaySlotOf(pc)` finds the slot by `mid`.
  - `ontrack` delivers the slot's track to a separate `onRelaySlotTrack(remoteId, track)` and never to the remote stream.
  - `mediaSenderFor` and `applyPeerVideoSenders` skip the slot.
  - A replaced connection starts without a slot.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/media-send-slots.test.ts src/lib/rtc/session/bindings.test.ts src/lib/rtc/session/mesh-connectivity.test.ts src/meet-core/src/meet-video-sender.test.ts`
- **Parallel with:** `chunk-d-planner`

### Chunk D: pure planner

- **id:** `chunk-d-planner`
- **Skill:** workspace
- **Inputs:** per-link hint mapping — `path: packages/apps/src/meet-core/src/meet-video-hints.ts:118`; relayed pair check — `path: packages/apps/src/lib/rtc/stats.ts:17`
- **Done when:**
  - A pure module `meet-core/meet-relay-plan.ts` holds `MEET_RELAY_TUNING` and `planRelayTree(input)`, which returns relays, children per relay, and direct viewers. Its input:
    - viewers with their views;
    - `relay-cap`;
    - pair relayed flags;
    - health;
    - drop and hold timestamps;
    - the sender's outgoing budget;
    - the previous plan.
  - It applies every rule in the spec:
    - K, and R = min(2, eligible candidates, relays that fit the budget), with no tree while there is no budget median yet;
    - eligibility checked on the candidate's link to the sender only (connected, not TURN); relay → child links are the relay's job;
    - a candidate that announced `relay-cap {ok: false}` to this sender (because it relays for someone else) is not eligible;
    - a candidate with no health report yet counts as healthy;
    - F;
    - sticky relays and children, then the lowest id;
    - fewest-children placement;
    - the 30 s holds;
    - the health drop after 5 s of `cpu` or too many encodings.
  - An injected clock drives the timers.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-relay-plan.test.ts`
- **Parallel with:** `chunk-a-relay-frames`, `chunk-b-admin-switch`, `chunk-c-relay-slot`

### Chunk E: relay and child runtime, session wiring

- **id:** `chunk-e-runtime`
- **Skill:** workspace
- **Inputs:** session hooks — `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:174`, `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:234`; per-link apply — `path: packages/apps/src/meet-core/src/meet-send-encoding.ts:53`; prototype — branch `spike/meet-cascade`, `packages/apps/src/meet-core/src/meet-cascade.ts`
- **Done when:**
  - `meet-core/meet-relay-tree.ts` runs the three roles with an injected clock and stats reader.
  - **Sender:**
    - re-plans with `planRelayTree` every second and on the spec's events;
    - sends only changed `relay-plan` and `relay-via`;
    - gives relay links the uplift within `maxVideoProfile`;
    - pauses a child's direct link only after `relay-ok`;
    - restores it at once on `relay-direct`.
  - **Relay:**
    - relays for one sender only: after a non-empty plan from S, sends `relay-cap {ok: false}` to every other peer, drops other plans (first plan wins), and restores the cap on an empty plan;
    - skips a planned child whose link is down or on a TURN pair (`replaceTrack(null)`, no encode);
    - forwards with `replaceTrack` and per-child `setParameters` from `hintEncodingForView`;
    - empties a slot with `replaceTrack(null)` at once on `relay-direct`;
    - sends `relay-health` every 2 s.
  - **Child:**
    - swaps the track in the sender's stream after relayed frames decode, and re-binds video elements;
    - sends `relay-ok`;
    - falls back on a 1 s stall, a link drop, or no start within 5 s (counted once the relay link is up and again from the frames stream's first announce, at most 15 s after `relay-via`; #2728), and holds direct for 30 s.
  - `MeetRtcSession` wires it only when `limits.relayTree` is true.
  - A camera turned off, a share starting, or the sender leaving ends the tree.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-relay-tree.test.ts src/meet-core/src/meet-rtc-session.test.ts src/meet-core/src/meet-send-encoding.test.ts`
- **Parallel with:** `chunk-f-admin-toggle`

### Chunk F: admin toggle

- **id:** `chunk-f-admin-toggle`
- **Skill:** apps-ui
- **Inputs:** RTC pane rows — `path: packages/apps/src/admin-core/src/admin-realtime-collaboration-pane.tsx:144`
- **Done when:**
  - The RTC settings pane has one switch row, "Pass video on in large calls", with the description "With more than four people, fast computers pass video on, so the person everyone watches uploads less.", following the dialog norm (label and description | control, autosave).
  - It reads and writes `relayTree`, and is off by default.
  - Mock bootstrap and stories include it.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/admin-core` and the pane's Storybook story
- **Parallel with:** `chunk-e-runtime`

### Chunk G: multi-browser e2e and measurement

- **id:** `chunk-g-e2e`
- **Skill:** testing
- **Inputs:** harness method from the spike: one browser per person, a canvas camera with a timestamp barcode, and PSNR against a re-rendered reference. Branch `spike/meet-cascade`, and the spike report in the session notes.
- **Done when:**
  - The development `localStorage` override makes every test browser eligible (cores, pointer; since #2816 a mobile user agent still never relays) and injects an outgoing budget that fits R = 2, because the nightly live-tier runner (`ubuntu-latest`, 4 vCPUs) uses fake devices that often report no `availableOutgoingBitrate`.
  - `meet-relay-tree` and `meet-relay-tree-measure` are added in their sorted places to `liveTierSpecs` in `packages/apps/e2e/live-tier.mjs`, so the first runs in `nightly-live-e2e.yml` and the measure spec runs under `playwright.live.config.mjs`. The default Playwright config serves Storybook and skips live specs.
  - `e2e/meet-relay-tree.spec.ts` covers 6 people with the switch on (development override) and one pinned speaker. It asserts:
    - two relays and three children are planned;
    - children render relayed frames;
    - the speaker pauses direct encodes only after `relay-ok`;
    - closing a relay's page brings its children back to direct video within 3 s;
    - with the switch off, no relay slot exists.
  - `e2e/meet-relay-tree-measure.spec.ts`, skipped unless `WGW_MEET_MEASURE=1`, prints the off/on table for 6 and 10 people when run with `playwright.live.config.mjs`. The table is posted on the Task PR.
- **Verify with:** `pnpm --dir packages/apps exec playwright test --config playwright.live.config.mjs e2e/meet-relay-tree.spec.ts`
- **Parallel with:** none (after `chunk-e-runtime`)

- **Chunk V: Cross-chunk verify** — read-only verifier subagent; prompt from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md); `done-when`: verifier `PASS` or `PASS_WITH_NITS` and parent ran [done-checklist](../../skills/developer/done-checklist.md).

## Test plan

- [ ] API: OpenAPI first, then a failing feature test for the setting and the join payload, then `composer done-gate`.
- [ ] Vitest for every pure part first:
  - frame codec;
  - planner rules on an injected clock;
  - slot identity;
  - the runtime's role transitions with a fake stats reader.

  Test commit before the code commit.

- [ ] RTL and Storybook for the admin toggle.
- [ ] Playwright e2e with 6 browsers (chunk G), in the live tier (`liveTierSpecs`, `playwright.live.config.mjs`). It runs in the nightly live e2e job, not in `apps-e2e`; the Task PR author runs it locally and posts the result on the PR.
- [ ] Measurement spec at 6 and 10 people. Table on the PR.

## Doc updates (only if user wants)

- `packages/apps/src/lib/rtc/README.md`: one section on the relay slot and relay frames.
- Admin help text for the switch: what it does, and that it is off until real-device numbers (#2466) are in.
