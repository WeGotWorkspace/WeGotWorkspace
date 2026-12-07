Source: #2630 (body-hash: c68036c7)
Goal: WeGotWorkspace/Product#77

# Meet video passed on as encoded frames over the data channel

Technical design for step 6 of milestone 19 "Meet: video for 10+". It builds on the relay tree of Epic #2561 (#2562 on main, behind "Pass video on in large calls") and on spike #2567, whose report is the last two comments on that issue. The prototype is on branch `spike/meet-datachannel-frames`, in `packages/apps/spikes/meet-dc-frames/`. The slices are #2631–#2640; [tasks.md](./tasks.md) maps them to chunks.

## Goal

When the relay tree kicks in for a sender, that sender's video stops travelling as WebRTC video tracks. It travels as **encoded frames over data channels**:

- the sender encodes once with WebCodecs;
- direct viewers get the encoded bytes from the sender;
- relays copy the same bytes to their children, without decoding and encoding again;
- every link paces itself and drops temporal layers when it falls behind;
- viewers decode in a worker and show the result in the existing tile, in step with the sender's audio, which stays a normal WebRTC track.

What the spike measured (6 people on one M5 Pro, headless Chromium, VP8 unless noted):

| | Frames over data channels | Re-encode tree #2562, same day |
|---|---|---|
| Delay without lip sync | 33 / 41 ms (p50 / p95), direct and relayed alike | 19 / 30 ms direct, 34 / 45 ms relayed |
| Delay with lip sync | 78–82 / 91–104 ms (video waits for audio) | video 39–55 ms ahead of audio |
| Extra delay per relay hop | about 0 ms | about 15 ms |
| Relay CPU over a viewer | about +15 ms/s (forwarding 0.3–0.6) | an extra encode, 56 ms/s |
| Stream per child | about 570 kbps (VP8), 830 kbps (AV1) | relay up 693 kbps |
| Freezes, steady call | 0 | 0 |

Safari (real, through safaridriver) ran as viewer, relay and speaker. An iPhone 15 Pro decoded every codec at 30 fps with 1–2 ms per frame. Firefox works through fallbacks. A low-end Android phone is not measured yet; that is part of the gate (#2640).

## Non-goals

- Audio over the data channel. Audio stays on the WebRTC media channel (decided by Wouter).
- Small calls. While a sender has 4 or fewer viewers showing its camera, nothing changes: direct WebRTC video, as today.
- A second level of relays. The wire format carries the original capture time and seq through any number of hops, but the planner hands out one level only.
- H.264 on this path. Its hardware encoder took 250–530 ms for a keyframe on request, and it has only `L1T2` outside Chrome.
- Sending two codecs at once for mixed rooms (open question).
- Raising the room cap above 12 (#2627 keeps 8 or 12).
- Peer forwarding instead of TURN (#2629). It is a follow-up on top of this Epic.
- Phones or tablets as relays. The relay rules of #2562 stay.

## Affected packages

- **packages/apps**
  - New shared module `src/lib/rtc/frames/`: wire format, per-link sender, reassembler, receiver, capture and render adapters, codec worker, codec choice, clock sync. It has no Meet imports, so a later call from Docs or Sheets can use it.
  - `src/meet-core/`: the relay tree gets a frames carrier next to its RTP relay slot; session wiring; tuning.
  - Admin UI: one row in the RTC pane, after Wouter approves label and place.
- **packages/api**: one admin RTC setting, served in the Meet join result; OpenAPI for both.

## The switch

- **Admin RTC setting** stored as `meet_video_frames`, **default off**.
- The server serves `rtc.limits.videoFrames: true` only while `meet_relay_tree` is also on. Frames are a way of passing video on in large calls, so they never run without the tree.
- A client that does not get `videoFrames: true`:
  - sends no `frames-cap`, or sends it with `ok: false`;
  - opens no frame channels;
  - creates no codec worker.
- The admin row's label and place are visible UI and wait for Wouter (open decision 1 in [plan.md](./plan.md)). The proposal is a row under "Pass video on in large calls", greyed out while that switch is off, like "People per call" in #2627.

## When frames are used

Frames are used **per sender**. All of these must hold:

1. Both switches are on (`videoFrames`).
2. The relay tree has kicked in for this sender: more than K = 4 viewers show its camera (`planRelayTree` returns relays).
3. The sender's browser has `VideoEncoder` and a capture path (below), and passes the encode-cost gate for at least VP8 at 640×360.

A viewer gets frames from that sender (directly or through a relay) when it sent `frames-cap {ok: true}`, has `VideoDecoder` and a render path, and decodes the room codec. Every other viewer stays on direct WebRTC video, exactly as today.

When condition 3 fails, the sender uses the RTP relay tree of #2562 instead. The two carriers never mix for one sender at one time.

## Links and channels

**Capability.** A new frame on the existing `meet` channel (id 1), next to `view` and the relay frames:

| Frame | Direction | Body | Limit |
|---|---|---|---|
| `frames-cap` | everyone → everyone, on channel open and on change | `{ok, dec: [<codec id>...]}` | 128 B |

`dec` lists the codecs this client decodes power-efficiently (see Codec choice). The same rules apply as for `view`: `v: 1`, raw size check before `JSON.parse`, invalid frames dropped, old clients ignore unknown types.

**Channels.** Once both sides of a link have sent `frames-cap` with `ok: true`, each side creates three negotiated channels on that peer connection. Creating a negotiated channel on a live connection needs no new offer, because the SCTP association already exists for `meet`.

| Label | Id | Options | Carries |
|---|---|---|---|
| `vdelta` | 2 | `ordered: false, maxRetransmits: 0` | pieces of non-key frames |
| `vkey` | 3 | reliable, ordered | pieces of keyframes |
| `vctl` | 4 | reliable, ordered | JSON control, 256 B per message |

Id 2 was reserved for an unreliable channel in `meet-data-channel.ts`; this is that channel. With the switch off or an old client, none of them is created, and id 2 stays unopened as today.

**Why a separate `vctl`:** keyframe requests and clock pings must not wait behind chat images, which travel as 16 KB chunks on `meet` (#2495).

**No worker for channels.** No browser can transfer an `RTCDataChannel` to a worker (phase 1), so sending and receiving stay on the main thread. They only copy small buffers (2–15 KB per frame); encode and decode run in a worker.

## Wire format

One encoded frame travels as 1 to 64 **pieces**. A piece is at most 16 KB including its header. Safari accepts a message above its 256 KB `maxMessageSize` and then loses it without an error, so pieces stay small.

Piece header, 32 bytes, big-endian:

| Offset | Type | Field |
|---|---|---|
| 0 | u8 | version, 1 |
| 1 | u8 | flags: bit 0 keyframe, bit 1 config change (codec or size differs from the previous keyframe) |
| 2 | u8 | temporal layer (0 = base) |
| 3 | u8 | codec id: index into the allow-list |
| 4 | u8 | stream index on this link (announced on `vctl`) |
| 5 | u8 | rung: 0 main, 1 small, 2 share |
| 6 | u16 | reserved, 0 |
| 8 | u32 | seq: frame number from the encoder, +1 per frame of this stream |
| 12 | u32 | ref: seq this frame needs decoded first; `0xffffffff` for a keyframe |
| 16 | f64 | capture time, sender's wall clock, ms |
| 24 | u16 | piece index |
| 26 | u16 | piece count |
| 28 | u32 | frame byte length |

**Codec allow-list**, the only strings ever passed to `configure()`:

| Id | Codec string |
|---|---|
| 0 | `vp8` |
| 1 | `vp09.00.10.08` |
| 2 | `av01.0.04M.08` |

**Stream announce on `vctl`:** `{t: "stream", idx, sender, kind: "camera" | "share", rung, codec, w, h}`. The receiver maps the u8 index to a sender peer id per link. A relay announces the original sender on its links to children. `w` and `h` are the coded size.

**Other `vctl` messages:**

- `{t: "key", idx}`: ask for a keyframe;
- `{t: "ping", a}` and `{t: "pong", a, b}`: clock sync;
- `{t: "rung", sender, want: "main" | "small"}`: which rung a receiver wants.

**Receiver limits.** A piece is dropped when:

- its version is not 1;
- its codec id is not in the allow-list;
- its piece count is above 64;
- its piece index is out of range;
- its stream index was never announced on this link;
- it disagrees with earlier pieces of the same frame (flags, layer, length).

At most 8 incomplete frames per stream are kept, and an incomplete frame is dropped after 1 s.

The existing chat binary frames (`data-channel-frames.ts`) use a different 8-byte header for one reliable channel. The video wire format is separate because it needs the layer, ref and capture time on every piece, and pieces of one frame may arrive out of order on `vdelta`.

## Sender

**Capture**, picked by feature detection, never by user agent:

| Path | Where | Browsers seen in phase 1 |
|---|---|---|
| `MediaStreamTrackProcessor` on the main thread; each `VideoFrame` transferred to the codec worker | main thread | Chrome |
| camera track transferred to the codec worker; `MediaStreamTrackProcessor` there | worker | Safari (Mac and iPhone) |
| hidden `<video>` + `requestVideoFrameCallback` + `new VideoFrame(video)`, transferred | main thread | Firefox |

**Encode.** One codec worker per call. Per sent stream one `VideoEncoder`:

- main rung 960×540, about 1.2 Mbps target, 30 fps;
- `latencyMode: "realtime"`;
- `scalabilityMode: "L1T3"` where `isConfigSupported` accepts it. Firefox has no layers for AV1, so the codec choice drops AV1 for a Firefox sender.

The `ref` of each frame follows the `L1T3` pattern (T0 refers to the previous T0, T1 to the T0 before it, T2 to the frame before it). The encoder's own metadata (`svc.temporalLayerId`) sets the layer.

**Keyframes:**

- Requests within 300 ms are coalesced into one keyframe.
- Realtime rate control can drop a requested keyframe (seen at 720p in every browser). So the encoder checks the next output and asks again when it is not a keyframe.
- The encoder is configured as soon as a sender has 4 viewers showing it, one before the tree kicks in, so the first frame is not late.

**Per-link sender** (one per link and stream):

- Keyframes go on `vkey` and are never dropped.
- Before each delta it compares `bufferedAmount` with a budget: 120 ms of what the link drained lately, between 4 KB and 24 KB.
- It drops T2 above half the budget, T1 above the budget, and T0 only above three times the budget. One encoded stream thus reaches different children at 30, 15 or 7.5 fps.
- After a dropped T0 it skips until the next keyframe. Once its queue has drained, it asks upstream for one (at most 1 per 500 ms).
- An unpaced burst lost 7–30% of messages in phase 1 with no network loss, so pacing is required.

## Relay

The relay tree of #2562 stays the planner and the trust model. In frames mode:

- **Planning.** `planRelayTree` picks relays and children with the same K, R, F, eligibility, stickiness and holds. The budget check counts the frame stream's current bitrate per link (relays and direct frame viewers) instead of `upliftBps` per relay. No relay slot is added.
- **Forwarding.** A relay passes each piece of the planned sender's stream to the per-link senders of the children in its `relay-plan`, byte for byte, after rewriting only the stream index (byte 4) to that link's index. It also decodes the stream for its own tile.
- **Pacing per child.** Each child link has its own per-link sender, so a slow child thins only its own link.
- **Keyframe requests.** A relay that gets `{t: "key"}` from a child passes one request upstream at most every 500 ms.
- **One sender only.** As in #2562: after a non-empty `relay-plan` from S, the relay sends `relay-cap {ok: false}` to everyone else.
- **Trust.** A child accepts frames for sender S only:
  - on a stream that the relay announced with `sender: S`;
  - from the relay that S named in a `relay-via` over S's own connection.

  Any other stream from a relay is dropped. A relay could alter bytes it forwards; that is the same accepted risk as in #2562.

## Receiver

- **Order and decodability.** Frames are ordered by seq per stream. A frame is decoded only when it is a keyframe, or its `ref` was decoded.
  - A lost T2 breaks nothing.
  - A lost T1 skips the T2 frames that depend on it.
  - A lost T0 waits for a keyframe and asks for one.
- **Decode.** `VideoDecoder` in the codec worker, with `optimizeForLatency: true`.
  - It is configured from the allow-list only.
  - It is reconfigured at a keyframe with the config-change flag.
  - A decoder error resets it and asks for a keyframe.
- **Render.** Into a `MediaStreamTrack`, picked by feature detection:

  | Path | Browsers seen in phase 1 |
  |---|---|
  | `MediaStreamTrackGenerator` on the main thread | Chrome |
  | `VideoTrackGenerator` in the codec worker, its track back on the page | Safari (Mac and iPhone) |
  | canvas + `captureStream()` | Firefox |

- **Into the tile.** That track replaces the sender's video in the sender's remote stream, the same swap the relay child does today. Tiles, mini player and picture-in-picture do not change.

## Lip sync

- **Clock.** Each viewer estimates its offset to each frame sender's clock with ping/pong on `vctl`, over its own direct link to that sender (the mesh has every pair). It pings every 2 s and keeps the median offset of the 5 lowest round trips of the last 30 s. Relays never touch capture times.
- **Target.** A decoded frame is shown at `capture time + offset + target`. The target is the larger of:
  - the video delay, p90 over the last 3 s;
  - the audio delay of that sender's WebRTC audio track: receiver stats plus the output delay.
- **Output delay.** `AudioContext.outputLatency` where it reports more than 0. Otherwise a per-browser value from the tuning object. Safari starts at 60 ms: in the spike its stats said 55 ms while the real audio delay was 119 ms.
- **Audio waits too.** When video is the slower one, the audio receiver's `jitterBufferTarget` is raised where it exists.
- **Smoothing.** The target moves by at most 10 ms per second. A frame already later than its target is shown at once, and no frame is held more than 300 ms.

## Codec choice

**Default order: AV1 > VP9 > VP8** (decided by Wouter). Encoder quality turned out to depend on the speaker's browser, so the proposal (Epic open question 1) is that each speaker ranks by a quality test of its own encoder. The default order is the tie-break, and it is used before the test has run.

- **What viewers decode.** Each client lists in `frames-cap.dec` the codecs for which `mediaCapabilities.decodingInfo` (540p, 30 fps) says `powerEfficient`. VP8 is always listed: everyone can decode it.
- **The pick.** The sender considers the codecs that:
  - every receiver of its frames lists (direct viewers and relays, and each relay's children);
  - its encoder supports with `L1T3`;
  - pass the encode quality test;
  - pass the encode-cost gate.

  Among those, it picks the one with the highest score in its own quality test at the rate nearest the stream's target. Within 1 dB, the default order breaks the tie.

  Relays copy bytes, so the whole subtree must decode the same codec.
- **Encode quality test.** A supported encoder is not always a good one, and the ranking differs per browser. So once per device, browser version and codec, the sender encodes a short synthetic clip at 960×540 at 400 and 900 kbps, decodes it with its own `VideoDecoder`, and records PSNR. It runs in the codec worker, outside a call or while the encoder warms, and is remembered like the encode cost.
  - **Floor.** A codec below 35 dB at 900 kbps is never sent from this device, but stays in its `dec` list. That drops Safari 26.6's AV1 encoder: about 27–30 dB at every bitrate in Safari's and Chrome's decoders alike (it tags full-range input as limited-range BT.709). Its AV1 decoder is fine.
  - **Rank.** Codecs above the floor are ranked by their score at the test rate nearest the stream's target: 900 kbps for the main rung, 400 kbps for the small one. Firefox 161 VP9 levels off near 41.7 dB, under VP8's 44.8 dB at 900 kbps, so a Firefox speaker sends AV1 or VP8.
  - **No browser-name list.** The test covers phones too, and a fixed encoder ranks itself back in.
- **Encode-cost gate.** AV1 and VP9 encoding is software even on an M5, so `powerEfficient` encode answers are not trusted; Firefox even claims a power-efficient AV1 encode that is software. The sender measures its own encode time.
  - When the p90 per frame stays above 40% of the frame interval for 3 s, it steps down: AV1 → VP9 → VP8, then the main rung to 640×360.
  - When even that is too slow, the sender leaves the frames path and uses the RTP relay tree.
- **Stepping up.** The sender remembers its measured cost per codec and size on this device (`localStorage`, wrapped in try/catch, no personal data). It steps up only when the remembered cost fits, at most once per 60 s.
- **Joiners.** A viewer joining with a shorter `dec` list moves the sender down at once. The sender moves back up only after that viewer has been gone for 30 s.
- **Switching.** A codec change happens at a keyframe with the config-change flag, announced on `vctl` first.

Measured cost per encoder in the spike (Chromium, 960×540, 30 fps): camera only 28, VP8 98, VP9 116, AV1 144 ms/s.

Quality on real camera content, bitrate for about 45 dB PSNR (spike #2567, M5 Pro Mac, 2026-12-07):

| Speaker browser | Ranking | AV1 | VP9 | VP8 | H.264 |
|---|---|---|---|---|---|
| Chrome | AV1 ≈ VP9 > H.264 > VP8 | ~460 | ~515 | ~920 | ~770 |
| Safari 26.6 | VP9 ≥ VP8; never AV1 | broken (30 dB) | ~1700, better than VP8 below ~800 kbps | ~1010 | tops out at 42 dB |
| Firefox 161 | AV1 > VP8; avoid VP9 | ~445 | levels off at 41.7 dB | ~930 | ~945 |

An earlier synthetic test, where Chrome VP9 did worse than VP8, does not hold on camera content.

What browsers announce (`mediaCapabilities`, `webrtc`): Chrome lists AV1, VP9 and H.264 decode as power-efficient, not VP8. Safari on a Mac lists VP9, not AV1. A room with a Safari Mac viewer therefore lands on VP9, and a Safari speaker sends VP9 or VP8 because of the quality test.

## Small rung

- A second stream at 320×180, about 150 kbps, `L1T3`, in the room codec, encoded only while at least one receiver wants it.
- **Who wants it.** A receiver wants the small rung when its view hint for the sender is 180 px tall or less. It also wants it when its link has not carried the main rung's T0 for 3 s: one stream only thins to a quarter of its frame rate, so a slower link needs a smaller stream.
- **Per link.** Each link carries one camera rung per sender per receiver. A relay gets every rung one of its children wants and forwards each child only its own.
- **Switching.** A rung switch happens at a keyframe of the new rung; the child shows the old rung until the new one decodes.
- **Cost.** The gate counts both encodes.

## Screen share

- A share is its own stream (`kind: "share"`, rung 2) on the same channels, planned by the same relay rules once more than 4 people show it.
- **Rung.** It follows today's share target: the short edge scaled down to 720p or the admin ceiling, whichever is lower, never up; 8 fps (4 in low-data mode); the detail hint. It uses `L1T3`, so a slow link thins the frame rate, not the sharpness.
- **Stalls.** Children wait 3 s without a decoded share frame before they fall back, because a still screen sends few frames.
- **Fallback.** A presenter that fails the encode-cost gate stays on today's share path.

## Switching between carriers

The hybrid of #2566 stalled when it swapped carriers under load. Here a viewer swaps only twice per tree, both times make before break:

- **Into frames.** The viewer keeps direct WebRTC video until frames decode. Then it swaps the track and sends `relay-ok`. Only then does the sender pause that link's video sender (`active = false`), as in #2562.
- **Out of frames.**
  - **Stall:** 1 s without a decoded frame, or 3 s for a share. The viewer swaps back to direct video at once and sends `relay-direct`. The sender restores that link at once and holds the viewer direct for 30 s.
  - **Tree ends:** the sender restores direct video on every link first, and keeps sending frames for 2 s, so viewers swap back without a gap.

## Edge cases

- **A relay that is also a speaker** keeps its own camera stream and the forwarded stream apart: they get different stream indexes on each link.
- **The sender leaves.** Streams end with the peer, through the normal leave path.
- **A relay leaves.** Its children stall and fall back (about 1–1.5 s freeze, as in #2562). The sender re-plans.
- **ICE restart, or a replaced connection.** Channels belong to their peer connection. A new connection opens them again after both sides send `frames-cap`, and the receiver asks for a keyframe.
- **Tab in the background.** Encoders and decoders keep running in the worker. The render path may be throttled by the browser; when the tab comes back, the receiver drops queued frames older than its target.
- **Low-data mode.** The viewer asks for the small rung.
- **Old client on either side.** No `frames-cap`, so no channels and no frames on that link. That viewer stays on direct WebRTC video and is counted in the sender's budget as today.

## Security

- **Bounded input.** Every byte that reaches `VideoDecoder` comes from a peer in the call. The decoder only gets a configuration from the allow-list, and only frames that passed the header checks and size limits.
- **Bounded memory.** At most 8 incomplete frames per stream, 1 MB per frame, 1 s TTL.
- **Control messages** have a raw size limit before `JSON.parse`, and unknown fields are dropped.
- **No new server surface** besides one boolean setting.
