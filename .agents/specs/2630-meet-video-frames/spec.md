Source: #2630 (body-hash: 1c58eddb)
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
- **AV1, for now** (decided by Wouter, 2026-12-07). Codec id 2 is reserved for it in the wire format, and the pick takes an ordered list, so adding it later needs no format change. Data from #2567 for that step:
  - AV1 wins at low bitrates (Chrome 42.6 dB at 231 kbps against VP9 40.9 at 203);
  - it wins for a Firefox sender (~445 kbps for 45 dB against VP8 ~930);
  - it encodes in software everywhere (144 ms/s against VP8 98 on an M5);
  - Safari 26.6's AV1 encoder is broken (about 30 dB at every bitrate; filed with WebKit as bug 334695), so a later AV1 step needs a check against it.
- Sending two codecs at once for mixed rooms (decided: mixed rooms fall to VP8).
- An admin setting for this path (decided by Wouter).
- Raising the room cap above 12 (decided after the real-device gate).
- Peer forwarding instead of TURN (#2629). It is a follow-up on top of this Epic.
- Phones or tablets as relays. The relay rules of #2562 stay.

## Affected packages

- **packages/apps**
  - New shared module `src/lib/rtc/frames/`: wire format, per-link sender, reassembler, receiver, capture and render adapters, codec worker, codec choice, clock sync. It has no Meet imports, so a later call from Docs or Sheets can use it.
  - `src/meet-core/`: the relay tree gets a frames carrier next to its RTP relay slot; session wiring; tuning.
  - Admin UI: no new row. At release, the "Pass video on in large calls" row goes (decided).
- **packages/api**: the build-based rollout gate and the room cap rule, served in the Meet join result; OpenAPI.

## Rollout: edge builds first, no admin setting

Decided by Wouter (2026-12-07): frames are **not an admin setting**. They replace the re-encode method of #2562, and they are validated on edge builds before they reach a release.

- **The gate is the build.** The server serves `rtc.limits.videoFrames: true` when either holds:
  - its installed version is an edge build (`X.Y.Z-edge.N`, see `ReleaseVersion`), or a development build without a VERSION file;
  - an API constant marks frames as released. It is false until the edge-build gate (#2640) passes, and #2640 sets it.

  So beta and stable installs see no change until then, and admins see no new row.
- **A client that does not get `videoFrames: true`:**
  - sends no `frames-cap`, or sends it with `ok: false`;
  - opens no frame channels;
  - creates no codec worker.
- **Per-link fallbacks stay for the rollout:**
  - an old client on either side of a link keeps direct WebRTC video;
  - a sender that fails the encode-cost gate steps down to VP8, then to 640×360, then to the existing RTP path: the re-encode tree where it runs, else direct video.

**The old switch and the cap** (decided by Wouter, 2026-12-07: it is no longer needed once frames replace the re-encode method):

- **Before release.**
  - Wherever `videoFrames` is true (edge and development builds), the server also serves `relayTree: true`, so the tree runs and edge builds test frames without the switch.
  - The #2628 cap rule reads this **effective** relay tree (the stored `meet_relay_tree` switch, or `videoFrames`), not only the stored switch: 12 when either is on, else 8. Edge builds therefore get 12 at once (decided by Wouter). `RtcSettingsService::meetMaxPeersLimit` changes from `relayTree()` (stored flag) to that effective value.
  - On a beta or stable release before #2640, `videoFrames` is false, so nothing changes there.
- **At release**, in the change that flips the constant (#2640):
  - the "Pass video on in large calls" row, the `meet_relay_tree` setting and the join result's `relayTree` are removed;
  - the cap loses its switch link and becomes a plain default of 12, still served as `rtc.limits.maxPeers`. "People per call" no longer greys out 12. Any raise above 12 is decided after the real-device gate;
  - #2565 (default-on of the re-encode tree) closes as not planned.
- **The re-encode tree** stays only as the fallback for a sender that fails the frames encode-cost gate, until #2640's numbers show it can go.

## When frames are used

Frames are used **per sender**. All of these must hold:

1. The join result says `videoFrames: true` (edge or development build, or released after #2640).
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

Id 2 was reserved for an unreliable channel in `meet-data-channel.ts`; this is that channel. Where frames are off, or with an old client, none of them is created, and id 2 stays unopened as today.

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

**Codec ids.** The allow-list of this build is ids 0 and 1: the only codec strings ever passed to `configure()`.

| Id | Codec string | In this build's allow-list |
|---|---|---|
| 0 | `vp8` | yes |
| 1 | `vp09.00.10.08` | yes |
| 2 | reserved for AV1 (later) | no: a piece with id 2 is dropped by the allow-list rule below |

**Stream announce on `vctl`:** `{t: "stream", idx, sender, kind: "camera" | "share", rung, codec, w, h}`. The receiver maps the u8 index to a sender peer id per link. A relay announces the original sender on its links to children. `w` and `h` are the coded size.

**Other `vctl` messages:**

- `{t: "key", idx}`: ask for a keyframe;
- `{t: "ping", a}` and `{t: "pong", a, b}`: clock sync;
- `{t: "rung", sender, want: "main" | "small" | "both"}`: which camera rung(s) of `sender` the far side wants on this link. A receiver asks for one; a relay asks for every rung one of its children gets, so `"both"` when they differ.
- `{t: "hello"}`: sent once when a link starts (#2729). The channels are negotiated, so one side's channels open before the other side made its own, and what it sent in that gap is lost. On `hello` a side announces all its streams again. The side that starts later always reaches a side that already reads, so one `hello` each is enough.

**Receiver limits.** Every check below runs on the header **before anything is allocated**. The frame length is a `u32` a peer chose, so a reassembler must never size a buffer from it unchecked. A piece is dropped when:

- the message is larger than 16 KB;
- its version is not 1;
- its codec id is not in this build's allow-list (0 or 1);
- its piece count is 0 or above 64;
- its piece index is out of range;
- its declared frame length is above 1 MB, or above what its piece count can carry (piece count × (16 KB − 32 bytes));
- its stream index was never announced on this link;
- it disagrees with earlier pieces of the same frame (flags, layer, length).

At most 8 incomplete frames per stream are kept, and an incomplete frame is dropped after 1 s. A frame buffer is allocated only for a piece that passed every check.

The existing chat binary frames (`data-channel-frames.ts`) use a different 8-byte header for one reliable channel. The video wire format is separate because it needs the layer, ref and capture time on every piece, and pieces of one frame may arrive out of order on `vdelta`.

## Sender

**Capture**, picked by feature detection, never by user agent:

| Path | Where | Browsers seen in phase 1 |
|---|---|---|
| `MediaStreamTrackProcessor` on the main thread; each `VideoFrame` transferred to the codec worker | main thread | Chrome |
| a `track.clone()` of the camera transferred to the codec worker; `MediaStreamTrackProcessor` there | worker | Safari (Mac and iPhone) |
| hidden `<video>` + `requestVideoFrameCallback` + `new VideoFrame(video)`, transferred | main thread | Firefox |

Safari's worker gets a clone because transferring a track detaches it on the page. The local preview and the direct WebRTC sender keep the original track, and direct video keeps flowing until the viewer sends `relay-ok`. Stopping frames stops the clone only.

**Encode.** One codec worker per call. Per sent stream one `VideoEncoder`:

- main rung 960×540, about 1.2 Mbps target, 30 fps;
- `latencyMode: "realtime"`;
- `scalabilityMode: "L1T3"` where `isConfigSupported` accepts it.

The `ref` of each frame follows the `L1T3` pattern (T0 refers to the previous T0, T1 to the T0 before it, T2 to the frame before it). The encoder's own metadata (`svc.temporalLayerId`) sets the layer.

**Keyframes:**

- Requests within 300 ms are coalesced into one keyframe.
- Realtime rate control can drop a requested keyframe (seen at 720p in every browser). So the encoder checks the next output and asks again when it is not a keyframe.
- The encoder is configured as soon as a sender has 4 viewers showing it, one before the tree kicks in, so the first frame is not late.

**Per-link sender** (one per link and stream):

- Keyframes go on `vkey` and are never dropped.
- **Late joiners.** A new per-link sender (a new direct viewer, a new relay, or a new child under a relay) sends no delta before a keyframe. It sends the latest keyframe of the stream, which the sender and every relay retain, on `vkey` first. When it has none yet, it asks upstream for one (`{t: "key"}`, under the 500 ms per-hop throttle and the encoder's 300 ms coalescing) and holds deltas until a keyframe went out on this link.
- Before each delta it compares `bufferedAmount` with a budget: 120 ms of what the link drained lately, between 4 KB and 24 KB.
- It drops T2 above half the budget, T1 above the budget, and T0 only above three times the budget. One encoded stream thus reaches different children at 30, 15 or 7.5 fps.
- After a dropped T0 it skips until the next keyframe. Once its queue has drained, it asks upstream for one (at most 1 per 500 ms).
- An unpaced burst lost 7–30% of messages in phase 1 with no network loss, so pacing is required.

## Relay

The relay tree of #2562 stays the planner and the trust model. In frames mode:

- **Planning.** `planRelayTree` picks relays and children with the same K, R, F, eligibility, stickiness and holds. The budget check counts the frame stream's current bitrate per link (relays and direct frame viewers) instead of `upliftBps` per relay. No relay slot is added.
- **Forwarding.** A relay passes each piece of the planned sender's stream to the per-link senders of the children in its `relay-plan`, byte for byte, after rewriting only the stream index (byte 4) to that link's index. It also decodes the stream for its own tile. *Interim (#2635 PR, lead's decision):* until that decode ships, a relay keeps the sender's direct WebRTC video for its own tile, so it downloads the speaker twice, and the planner charges that link (`relaysKeepDirect`).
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
  - **No keyframe yet.** A receiver that has no decoded keyframe for an announced stream sends `{t: "key", idx}` at once, and again under the 500 ms throttle while none arrives. A delta whose `ref` it never saw counts as "no keyframe yet", not as a loss, so a late joiner never waits for the stall timer.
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

Lip sync is a **first-class requirement and a release blocker** (decided by Wouter: do it well). Video and audio stay within **±30 ms** of each other in every browser and device: Chrome, Safari on a Mac and an iPhone, Firefox, and Chrome on Android, both direct and relayed.

- **Clock.** Each viewer estimates its offset to each frame sender's clock with ping/pong on `vctl`, over its own direct link to that sender (the mesh has every pair). It pings every 2 s and keeps the median offset of the 5 lowest round trips of the last 30 s. Relays never touch capture times.
- **Target.** A decoded frame is shown at `capture time + offset + target`. The target is the larger of:
  - the video delay, p90 over the last 3 s;
  - the audio delay of that sender's WebRTC audio track: receiver stats plus the output delay.
- **Output delay, per browser.** `AudioContext.outputLatency` is used where it reports more than 0. Otherwise each browser has its own value in the tuning object.
  - Safari, on a Mac and on an iPhone, starts at 60 ms. In the spike its stats said 55 ms while the real audio delay was 119 ms, so video ran about 60 ms ahead.
  - Chrome, Firefox and Chrome on Android start at 0 until measured.
  - #2640 measures every value on real devices and stores it.
- **Audio waits too.** When video is the slower one, the audio receiver's `jitterBufferTarget` is raised where it exists.
- **Smoothing.** The target moves by at most 10 ms per second. A frame already later than its target is shown at once, and no frame is held more than 300 ms.
- **Visible to testers.** The lip sync offset per remote is in the call's debug stats, so edge-build testers can report it.
- **Cost.** With lip sync, video waits for audio: about 80 ms instead of 33 ms raw. That is accepted (Wouter).

## Codec choice

**VP9 or VP8 per sender** (decided by Wouter, 2026-12-07; it replaces the earlier order AV1 > VP9 > VP8).

- **What viewers decode.** Each client lists in `frames-cap.dec` the codecs it knows (VP9, VP8) for which `mediaCapabilities.decodingInfo` (540p, 30 fps) says `powerEfficient`. VP8 is always listed: everyone can decode it.
- **The pick.** A sender sends VP9 when all of these hold, and VP8 otherwise:
  - every receiver of its frames lists VP9. Relays copy bytes, so the whole subtree must decode the same codec: direct viewers, relays, and each relay's children;
  - its encoder supports VP9 with `L1T3`;
  - its browser engine is on the "VP9 encodes well" list in the tuning object: Chromium and WebKit;
  - it passes the encode-cost gate.
- **Why an engine list.** Encode quality differs per browser and cannot be feature-detected. Firefox 161's VP9 encoder levels off near 41.7 dB on camera content, under VP8's 44.8 dB at 900 kbps, so a Firefox sender always sends VP8. The engine check lives in one place, next to the codec order.
- **Encode-cost gate.** VP9 encoding is software even on an M5, so `powerEfficient` encode answers are not trusted. The sender measures its own encode time.
  - When the p90 per frame stays above 40% of the frame interval for 3 s, it steps down: VP9 → VP8, then the main rung to 640×360.
  - When even that is too slow, the sender leaves the frames path and uses the RTP relay tree.
- **Stepping up.** The sender remembers its measured cost per codec and size on this device (`localStorage`, wrapped in try/catch, no personal data). It steps up only when the remembered cost fits, at most once per 60 s.
- **Joiners.** A viewer joining without VP9 moves the sender to VP8 at once. The sender moves back only after that viewer has been gone for 30 s.
- **Switching.** A codec change happens at a keyframe with the config-change flag, announced on `vctl` first.
- **Extensible.** The pick walks an ordered codec list with an engine list per codec. Adding AV1 later is a new allow-list id, a new order entry and a new engine list.

Measured cost per encoder in the spike (Chromium, 960×540, 30 fps): camera only 28, VP8 98, VP9 116 ms/s (AV1 144).

Quality on real camera content, bitrate for about 45 dB PSNR (spike #2567, M5 Pro Mac, 2026-12-07):

| Sender browser | VP9 | VP8 | Sends |
|---|---|---|---|
| Chrome | ~515 kbps | ~920 kbps | VP9 |
| Safari 26.6 | ~1700 kbps; better than VP8 below ~800 kbps | ~1010 kbps | VP9 |
| Firefox 161 | levels off at 41.7 dB | ~930 kbps | VP8 |

What browsers announce (`mediaCapabilities`, `webrtc`): Chrome and Safari on a Mac list VP9 decode as power-efficient. Chrome does not list VP8, but decodes it in about 0.4 ms per frame, and VP8 stays the fallback everyone gets.

## Small rung

- A second stream at 320×180, about 150 kbps, `L1T3`, in the room codec, encoded only while at least one receiver wants it.
- **Who wants it.** A receiver wants the small rung when its view hint for the sender is 180 px tall or less. It also wants it when its link has not carried the main rung's T0 for 3 s: one stream only thins to a quarter of its frame rate, so a slower link needs a smaller stream. And it wants it when its link is slow but not frozen (#2727): over a 4 s window it shows fewer than about 20 of 30 fps (0.65 of the rate) and fewer than 3 in 4 of the frames the sender made (counted from their seq numbers), and that lasts 2 s more. The long window keeps a link that hovers around 17–19 fps from crossing the line now and then and starting the wait over. A relay that thins a link to T0 and T1 (15 fps) trips this; a camera that runs at 15 fps by itself does not.
- **Per link.** Each link carries one camera rung per sender per receiver. A relay gets every rung one of its children wants and forwards each child only its own. Each rung is its own stream: own seq space, own index on every link, own fan-out at the sender and at each relay.
- **Switching.** A rung switch happens at a keyframe of the new rung; the child shows the old rung until the new one decodes. The hop keeps sending the old rung on that link until the new rung's keyframe went out there, and keeps asking the hop above for it until then.
- **One decoder per sender.** The child keeps one receiver per rung stream, but one decoder and one track for the tile. The shown rung goes to the decoder until a keyframe of the wanted rung arrives; that keyframe configures the decoder for its size, and from then on the old rung is dropped. The tile never swaps tracks.
- **The view hint picks the rung.** The child reads the hint it sends the sender (`rungForView(view).height`). A relay asks the hop above for `"main"`, `"small"` or `"both"`, the union of what its children get.
- **Back to main.** A receiver moved to the small rung by a slow link tries the main rung again after 30 s; slow again right after a try doubles the hold, up to 240 s. Slow while already on the small rung falls back to direct video.
- **On and off.** The sender opens the small rung's encoder as soon as a link wants it, and closes it 5 s after the last one stopped wanting it.
- **The small rung stops on its own** (it failed, or this browser cannot encode it): the sender's links on it go back to main. A relay whose source sent the small rung before and then nothing for 1.5 s does the same for its children. A child whose shown rung sent nothing for 500 ms takes a keyframe of the other rung, so the tile does not freeze.
- **Cost.** The gate counts both encodes: each sample is the main rung's encode time plus the small rung's for the same camera frame.

## Screen share

- A share is its own stream (`kind: "share"`, rung 2) on the same channels.
- **A separate share plan.** `planRelayTree` returns no relays while `sharing` is true, and that stays: a share still ends the presenter's camera tree, as today. A second plan runs only while a share is live:
  - its audience is the presenter's viewers whose `view` for the presenter has `on: true`. `view` has no share bit, and while a share is live the tile shows the share, so this set is the share audience;
  - it uses the same K, R, F, eligibility, stickiness, holds and budget as the camera planner, counting the share stream's bitrate;
  - the presenter never relays someone else while sharing (`mayRelay && !sharing`, as today); everyone else stays an eligible relay for the share.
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
- **No new server surface** besides one boolean in the join result (`rtc.limits.videoFrames`), derived from the build. There is no stored setting.
