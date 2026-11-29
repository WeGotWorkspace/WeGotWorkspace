# Meet video hints per connection

Derived from [spec.md](./spec.md). Chunk layout for #2463 (chunks A to D) and #2464 (chunks E and F).

## Goal

Receivers send a small `view` frame per connection (shown, tile size, featured). Senders map it onto a size ladder with 540p and a frame rate cap, clamp it by today's ceilings, and apply it per peer connection with `setParameters`. Then hidden tabs, low-data tiles and parked calls report "not shown" and get audio only, and a pinned person gets a featured picture within the sender's current total. Details and numbers: [spec.md](./spec.md).

## Budget

Draws from the Meet Epic #2461 (Goal WeGotWorkspace/Product#77). Displaces nothing: #2462 runs in parallel on separate code (screen share branch of `applyVideoSender`), and #2465 and #2466 wait for this work.

## Non-goals

- Tile limits, speaker rules, layout changes (#2465).
- Screen share sizing (#2462). A hint only pauses or resumes a share.
- Codec choice, simulcast, a media server, the shrinking uplink budget and CPU back-off (later #2461 items).
- `vad`, `rank`, `caps`, `sig` and channel id 2 (#1097 stays parked).
- Any API or admin setting change.

## What exists

- The send profile is picked from the remote peer count only: one peer 720p, more 360p. `path: packages/apps/src/meet-core/src/meet-video-sender.ts:42`
- `effectiveSendProfile` composes peer count, admin limit, relay and low-data with `clampVideoProfile`. `path: packages/apps/src/meet-core/src/meet-video-sender.ts:50`
- `clampVideoProfile` takes the lower of two profiles; the ranked list mirrors the server's admin profiles. `path: packages/apps/src/lib/rtc/video-profile.ts:49`, `path: packages/api/app/Services/Rtc/MeetVideoProfile.php:25`
- `applyVideoSender` sets `scaleResolutionDownBy` against a 720 capture height, `maxBitrate` and a fixed 24 fps, and turns the camera track off for the `audio` profile. `path: packages/apps/src/meet-core/src/meet-video-sender.ts:91`
- `applyMeetSendEncodings` already loops over peer connections and reads relay per connection, but applies one profile to all. `path: packages/apps/src/meet-core/src/meet-send-encoding.ts:27`
- Encoding changes are coalesced through `scheduleEncodingRefresh` and its drain; `peerConnections()` returns connections without their remote id. `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:110`, `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:139`
- The Meet data channel is negotiated on id 1; id 2 is reserved and not opened. `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:10`
- `vad`, `caps`, `rank` and `sig` are ignored names; the parser accepts only `chat` and never returns a sender field. `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:19`, `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:63`
- Incoming data frames are routed by `handleMeetDataFrame`: poke to a gated poll kick, everything else to chat. `path: packages/apps/src/meet-core/src/meet-poll-poke.ts:32`, wired at `path: packages/apps/src/meet-core/src/use-meet-call-session.ts:150`
- Sending to one peer goes through `mesh.sendJsonTo`, which drops a message while the channel is not open. `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:213`, `path: packages/apps/src/lib/rtc/session/data-channel-outbound.ts:31`
- The mesh reports `onPeerConnected` on peer connection state, not on data channel open; `openMeetDataChannel` has no open callback. `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:370`, `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:81`
- Low-data suppression only stops rendering: `hideVideo` comes from `remoteVideoSuppressed`, and the tile keeps the media element mounted as `sr-only`. `path: packages/apps/src/meet-core/src/meet-call-expanded.tsx:134`, `path: packages/apps/src/meet-core/src/meet-peer-tile.tsx:157`
- The filmstrip copy of a pinned person is mounted with `omitPlayback`, so only the featured copy plays. `path: packages/apps/src/meet-core/src/meet-call-expanded.tsx:130`
- Tile video uses `object-fit: contain`. `path: packages/apps/src/meet-core/src/meet-workspace.css:464`
- The mini player previews one subject chosen from speech levels, only while the call UI is parked or outside `/meet`. `path: packages/apps/src/meet-core/src/meet-call-mini-player.tsx:68`, `path: packages/apps/src/meet-core/src/meet-call-mini-player.tsx:91`
- Browser picture-in-picture exists only for the self preview. `path: packages/apps/src/meet-core/src/meet-self-preview-pip.tsx:17`
- Per-peer speech levels are already computed on the receiver. `path: packages/apps/src/meet-core/src/use-meet-speech-levels.ts:34`
- Measurements behind the ladder, fps caps, pause and resume times, keyframe cost and the WebKit `maxFramerate` gap are in the Epic body:

  > Pausing a link with `active=false`: video stops within about 100 ms (0 kbps); resuming gives the first frame after about 140 ms with one keyframe and no freeze. Each resolution step costs one keyframe, no freezes.

## Considered

Considered: the existing `applyMeetSendEncodings` and `effectiveSendProfile` path is extended per connection instead of a second sender pipeline, because it already reads relay per connection and coalesces applies. Rejected alternatives:

- **Reusing the reserved `caps` name** — rejected: in #1097 it means a device's video capacity, not a per-sender view; `view` keeps that name free.
- **Channel id 2 (unreliable)** — rejected: hints are rare full snapshots; a lost "resume" would leave a tile frozen.
- **One frame listing every remote** — rejected: it would tell each sender how the receiver shows others; one frame per connection carries only what that sender needs.
- **Adding `p540` to `VIDEO_PROFILES_RANKED`** — rejected: that list mirrors the server's admin profiles and would need an API change; the hint ladder is send-side only.
- **CSS-pixel sizing** (biggest savings in the spike) — rejected for now: it visibly softens tiles on high-density screens. Device pixels with dpr capped at 2 is the default; #2466 can retune the constant.
- **A strict peer-count ceiling for the pinned tile** — rejected: a pinned person in a call of 3 or more would stay at 360p and the Epic's "sharper than today" could not be met.
- **Capping the pinned person's uplink at today's total** (first draft) — rejected in review: the room for a sharper pin would have to come from other viewers of that same person, who show them in grid tiles at 360p, so in a docked call of 3 to 5 the pin gained nothing. The Epic bounds the viewer's total, so the receiver enforces that; the sender uplink budget stays a later #2461 item.
- **Pausing with `track.enabled = false`** — rejected: one camera track feeds every connection.
- **Receiver-only hiding with no sender change** — that is today's behaviour, which saves no bytes.

## Affected packages

- packages/apps

## Dependencies

1. Chunks A and B (frame codec, ladder and clamp) have no dependency on each other.
2. Chunk C (sender apply) needs A and B.
3. Chunk D (receiver registry and reporting) needs A and B. With C, it closes #2463.
4. Chunk E (not shown: hidden tab, low data, mini player, picture-in-picture) needs #2463 merged.
5. Chunk F (featured size and viewer total) needs #2463 merged. E and F touch different files except the registry hook; F starts after E's registry change lands or rebases on it.
6. #2462 is independent; if it lands first, chunk C rebases on its screen-share branch of `applyVideoSender`.

## Open decisions

- [ ] Speaker-detection source for #2465 (not a chunk of this plan; no chunk here depends on it). Recommendation recorded in [spec.md](./spec.md#speaker-detection-for-2465-open-choice): the receiver's local audio levels. #2465 confirms it in its own spec update.

Every choice for chunks A to F is made.

## Invariants

- Chat frames still parse, and reserved or unknown types never reach chat. A wrong router change shows a `view` frame as a chat line or drops chat. Proof: `path: packages/apps/src/lib/rtc/session/meet-data-channel.test.ts` assertion `ignores reserved and unknown types`; `path: packages/apps/src/meet-core/src/meet-poll-poke.test.ts` assertion `forwards non-poke frames to onChat`.
- No ceiling is ever exceeded. A wrong clamp lets a hint raise a link above admin, relay or low-data limits. Proof: `path: packages/apps/src/meet-core/src/meet-video-sender.test.ts` assertion `never exceeds the admin, relay, or low-data cap`.
- An encoding change never creates an offer. A wrong apply step renegotiates on every hint. Proof: `path: packages/apps/src/meet-core/src/meet-send-encoding.test.ts` assertion `changes the encoding for low data without a new offer`.
- A camera the user switched off stays off. A wrong apply path turns a camera on from a hint. Proof: `path: packages/apps/src/meet-core/src/meet-send-encoding.test.ts` assertion `keeps a camera the user switched off disabled when the encoding is applied again`.
- An admin `audio` ceiling still sends no camera. A wrong rung mapping sends video against the admin setting. Proof: `path: packages/apps/src/meet-core/src/meet-send-encoding.test.ts` assertion `disables the camera sender when the instance ceiling is audio`.
- After chunk D (#2463 done), main works without #2464: a peer that sends no hint gets today's profile, and calls connect as before. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/meet-core src/lib/rtc` and `cmd: pnpm --dir packages/apps exec playwright test e2e/meet-adhoc-two-users.spec.ts e2e/meet-audio-only-camera.spec.ts`.
- After chunk E, a hidden tab's own camera still reaches others. A wrong visibility hook pauses the tab's own senders. Proof: `path: packages/apps/e2e/meet-video-hints.spec.ts` assertion `a hidden tab keeps sending its own video`.

## Chunks

### Chunk A: `view` frame codec and routing

- **id:** `chunk-a-view-frame`
- **Skill:** workspace
- **Inputs:** parser and ignored names — `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:63`; router — `path: packages/apps/src/meet-core/src/meet-poll-poke.ts:32`
- **Done when:** `meetDcViewFrame` builds a frame and `parseMeetDcView` validates it exactly as the spec's wire format table says (256-byte raw limit checked before parse, `v === 1`, ranges, `on: false` ignores size, unknown and sender fields dropped). `handleMeetDataFrame` routes a valid `view` to a new `onView(raw)` and never to `onChat`. `parseMeetDcMessage` still returns `null` for a `view` frame.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/meet-data-channel.test.ts src/meet-core/src/meet-poll-poke.test.ts`
- **Parallel with:** `chunk-b-ladder`

### Chunk B: size ladder, frame rate and clamp

- **id:** `chunk-b-ladder`
- **Skill:** workspace
- **Inputs:** `effectiveSendProfile` — `path: packages/apps/src/meet-core/src/meet-video-sender.ts:50`; profile specs — `path: packages/apps/src/lib/rtc/video-profile.ts:20`
- **Done when:** a new pure module `meet-core/src/meet-video-hints.ts` holds the tuning constants, the five-rung ladder, `rungForView(view)` (contain-fit need, dpr capped at 2, 0.85 factor), `fpsForView(view)` (12, 15, 24 by CSS height; 24 when featured), and `clampHintToCeiling(rung, fps, ceiling)` using the ceiling from `effectiveSendProfile`. The featured exception and viewer total are not in this chunk.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-video-hints.test.ts src/meet-core/src/meet-video-sender.test.ts`
- **Parallel with:** `chunk-a-view-frame`

### Chunk C: sender apply per connection

- **id:** `chunk-c-sender-apply`
- **Skill:** workspace
- **Inputs:** per-connection loop — `path: packages/apps/src/meet-core/src/meet-send-encoding.ts:27`; drain and `peerConnections()` — `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:110`; data frame wiring — `path: packages/apps/src/meet-core/src/use-meet-call-session.ts:150`
- **Done when:** `MeetRtcSession` keeps the last valid hint per remote together with the peer connection whose data channel it arrived on (the dialer passes it with `onMeetData`), takes it from `onView`, ignores a hint whose connection was replaced, deletes it on leave, and calls `scheduleEncodingRefresh`. A per-link `audio` ceiling (relay) pauses that link with `active = false` instead of disabling the shared camera track; only the instance-wide admin `audio` ceiling disables the track. `applyMeetSendEncodings` receives `(remoteId, pc)` pairs and applies, per link, the clamped rung (`scaleResolutionDownBy`, `maxBitrate`), the frame rate cap and `active`. A link with no hint gets today's parameters byte for byte. The screen track follows only `active`. `active: false` never touches `track.enabled` or the audio sender. A rejected `setParameters` is retried once without `maxFramerate`. Applies per link are capped at 4 per second.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-send-encoding.test.ts src/meet-core/src/meet-video-sender.test.ts src/meet-core/src/meet-rtc-session.test.ts`
- **Parallel with:** `chunk-d-receiver-report` (different files; both need A and B)

### Chunk D: receiver registry and reporting

- **id:** `chunk-d-receiver-report`
- **Skill:** workspace
- **Inputs:** wire ranges and 0-size rule — `spec.md` section "Wire format"; tile playback mount — `path: packages/apps/src/meet-core/src/meet-peer-tile.tsx:156`; featured and filmstrip copy — `path: packages/apps/src/meet-core/src/meet-call-expanded.tsx:130`; no data channel open callback today — `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:81`
- **Done when:** a pure `meet-core/src/meet-view-registry.ts` aggregates registered elements per remote (largest size, featured if any) and runs the per-remote hysteresis (150 ms up, 2 s down hold, 10% band, 4 frames per second per connection) on an injected clock. A thin hook `useMeetViewReport(remoteId, ref, { featured })` registers the tile's media element with a `ResizeObserver`; `MeetPeerTile` calls it when it mounts playback and has neither `omitPlayback` nor `hideVideo`, independent of frames or camera state. The registry sends through `sendJsonTo` on the connection to that remote. `openMeetDataChannel` gets an open callback, surfaced as a mesh option `onMeetDataOpen(remoteId)`, and the registry re-sends the current view there. In this chunk the registry never reports `on: false`.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-view-registry.test.ts src/meet-core/src/meet-peer-tile.test.tsx src/lib/rtc/session/meet-data-channel.test.ts` and `pnpm --dir packages/apps exec playwright test e2e/meet-video-hints.spec.ts`
- **Parallel with:** `chunk-c-sender-apply`

### Chunk E: not shown means audio only

- **id:** `chunk-e-not-shown`
- **Skill:** workspace
- **Inputs:** registry from chunk D; low-data `hideVideo` — `path: packages/apps/src/meet-core/src/meet-call-expanded.tsx:134`; mini player subject and visibility — `path: packages/apps/src/meet-core/src/meet-call-mini-player.tsx:68`; self-only picture-in-picture — `path: packages/apps/src/meet-core/src/meet-self-preview-pip.tsx:17`
- **Done when:** the registry reports `on: false` for a remote with no registered element and for every remote while `document.visibilityState` is `"hidden"` (through the down hold), and `on: true` again through the up path on `visibilitychange`. A remote element that is `document.pictureInPictureElement` counts as one small shown tile, also while hidden. The mini player registers its subject with the card size whenever the card is visible, even while it shows the avatar. Low-data tiles stop registering, so low data lowers received bytes. The tab's own senders are unaffected by its visibility.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-view-registry.test.ts src/meet-core/src/meet-call-mini-player.test.tsx` and `pnpm --dir packages/apps exec playwright test e2e/meet-video-hints.spec.ts`
- **Parallel with:** none (first chunk of #2464)

### Chunk F: featured size and viewer total

- **id:** `chunk-f-featured`
- **Skill:** workspace
- **Inputs:** ladder and clamp from chunk B; per-link apply from chunk C; featured copy — `path: packages/apps/src/meet-core/src/meet-call-expanded.tsx:130`
- **Done when:** the featured tile registers with `featured: true`; the sender clamps a featured link with `remotePeers: 1` plus admin, relay and low-data limits. Before sending the featured frame, the receiver keeps its own total (sum of the requested rung bitrates over shown links, `on: false` counting as 0) at or below its budget (remote people times today's per-link profile bitrate, admin-clamped) by lowering only the featured request one rung at a time, re-checked whenever any link's view changes and without the 2 s down hold. The worked examples in the spec (3, 4 and 5 people docked, 4 people wide) are unit tests. The filmstrip copy of a pinned person registers nothing.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-video-hints.test.ts src/meet-core/src/meet-send-encoding.test.ts src/meet-core/src/meet-call-expanded.test.tsx` and `pnpm --dir packages/apps exec playwright test e2e/meet-video-hints.spec.ts`
- **Parallel with:** none (after `chunk-e-not-shown`)

- **Chunk V: Cross-chunk verify** — read-only verifier subagent per Task PR; prompt from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md); `done-when`: verifier `PASS` or `PASS_WITH_NITS` and parent ran [done-checklist](../../skills/developer/done-checklist.md).

## Test plan

Tests are named per acceptance criterion in [tasks.md](./tasks.md).

- [ ] Vitest for every pure part first (frame codec, ladder, clamp, viewer total, registry hysteresis on an injected clock), test commit before the code commit.
- [ ] RTL for the tile and stage wiring (`MeetPeerTile`, `MeetCallExpanded`, mini player): which elements register and with which flag.
- [ ] Playwright `e2e/meet-video-hints.spec.ts` with fake media: resolution step costs at most one keyframe and no freeze (#2463); hidden tab stops and resumes video, keeps sending its own; low data lowers received bytes (#2464). Heavy e2e runs only in the merge queue, so the PRs add the `run-full-ci` label.
- [ ] Manual measurement spec `e2e/meet-video-hints-measure.spec.ts`, skipped unless `WGW_MEET_MEASURE=1`: docked grid of 4 and 6, before and after, inbound and outbound kbps and encode ms per second; the table goes on the #2463 PR.
- [ ] Browser check: run the keyframe and hidden-tab cases in Playwright Firefox and WebKit once locally and note on the PR whether `maxFramerate` was applied.

## Doc updates (only if user wants)

- `packages/apps/src/lib/rtc/README.md`: one paragraph on the `view` frame next to chat and poke.
- `.agents/skills/meet/SKILL.md`: one invariant row, "video hints are advisory and clamped; pause uses `encodings[].active`, never `track.enabled`".
