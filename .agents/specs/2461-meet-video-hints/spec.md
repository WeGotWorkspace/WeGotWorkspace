Source: #2461 (body-hash: ca513137)
Goal: WeGotWorkspace/Product#77

# Meet video hints per connection

Technical translation of Epic #2461 for its Tasks #2463 (hint frame and per-connection apply) and #2464 (audio only when nothing is shown, sized pinned video). #2462 (share capture size), #2465 (visible tile limit and speaker rules, UI) and #2466 (real-device measurements) are built elsewhere; this spec only leaves room for them.

## Goal

Each receiver tells each sender, over the Meet data channel, how it shows that sender: shown or not, the tile size, and whether the tile is the featured (large) tile. The sender maps that hint onto a resolution, bitrate and frame rate for that one peer connection, clamps it by today's ceilings, and applies it with `RTCRtpSender.setParameters`. No renegotiation. A tile that is not shown gets audio only. A client that sends no hint gets exactly today's behaviour.

## Non-goals

- Hiding tabs or tiles is not part of #2463; it lands in #2464.
- A limit on how many tiles are shown, speaker rules, the "+N audio only" chip, layout changes (#2465).
- Screen share sizing, `contentHint`, share frame rate (#2462). A hint only pauses or resumes a share; it never resizes it.
- Codec changes, simulcast, a media server.
- The sender uplink budget that shrinks as viewers are added, CPU back-off from `qualityLimitationReason`, admin presets for the maximum number of people (later items in #2461).
- Speaker ranking or voice activity on the wire (`vad`, `rank` from parked Epic #1097). Channel id 2 stays unopened.
- New admin settings or a server change. The 540p rung is not an admin profile.

## Affected packages

- packages/apps only (`src/lib/rtc/`, `src/meet-core/src/`, `e2e/`). No API, no OpenAPI change.

## Wire format: the `view` frame

A new frame type on the existing negotiated Meet data channel (label `meet`, id 1, reliable and ordered). Hints are rare state changes, so they do not need the unreliable channel; id 2 stays reserved for `vad` and `rank`. The name `caps` also stays reserved: in #1097 it means "how many videos this device can take", which is a different message.

```json
{ "t": "view", "v": 1, "on": true, "w": 306, "h": 191, "dpr": 2, "feat": false }
```

| Field | Type | Rule |
|---|---|---|
| `t` | string | Exactly `"view"`. |
| `v` | integer | Exactly `1`. Any other version is ignored, so a later format can change shape. |
| `on` | boolean | `true`: the receiver shows this sender's video. `false`: it does not; send audio only. |
| `w`, `h` | integer | Tile size in CSS pixels, `0..8192`. Read only when `on` is `true`; then both must be at least 1. |
| `dpr` | number | `window.devicePixelRatio`, finite, `0.5..4`. Read only when `on` is `true`. |
| `feat` | boolean | Optional, default `false`. `true` when this is the featured tile (a pinned person in the featured area). |

- **One frame describes one sender: the one it is sent to.** The receiver sends a separate frame on each connection. A sender never learns how the receiver shows anyone else.
- **The sender of a frame is the connection it arrived on.** The frame has no `from`, `to`, peer id or name field; any such field, and any unknown field, is ignored.
- **Size limit:** the raw JSON is at most 256 bytes. A longer frame is dropped before `JSON.parse`.
- **Invalid frame:** dropped. The last valid hint for that connection stays in force.
- **Each frame is a full snapshot.** The last valid frame wins. There is no sequence number; the channel is ordered.
- **Old clients:** their parser accepts only `chat` (and `poke` in the router), so a `view` frame is ignored there. Verified in `parseMeetDcMessage`.
- **Not a command channel.** A hint can only choose a quality within the sender's own ceilings. It cannot switch a camera on, unmute, or reach any server-recorded control.

## Size ladder and frame rate

The hint ladder is the existing profile rungs plus 540p. It lives in the Meet send code, not in `VIDEO_PROFILES_RANKED`, because that list mirrors the server's admin profiles.

| Rung | Frame height | `maxBitrate` |
|---|---|---|
| 720 | 720 | 1 200 000 |
| 540 | 540 | 800 000 |
| 360 | 360 | 500 000 |
| 270 | 270 | 250 000 |
| 180 | 180 | 120 000 |

**Which rung a tile needs.** Tiles draw video with `object-fit: contain`, so a 16:9 picture fills `min(h, w × 9/16)` CSS pixels of height. The need is that height times `min(dpr, 2)`: a dpr of 3 on a phone is not worth the bytes. The rung is the smallest one whose height is at least `0.85 × need`. Above 720 the rung is 720. These are the "device pixels, capped" numbers from the Epic's measurements.

**Frame rate cap, by tile height in CSS pixels:** below 120 px: 12 fps; below 240 px: 15 fps; otherwise 24 fps (`CAMERA_MAX_FRAMERATE`). The featured tile always gets 24 fps.

**One module holds every tuning constant** (dpr cap, 0.85, fps thresholds, debounce and hold times). #2466 can retune them without touching logic.

## Clamping

The hint never raises anything above today's ceilings.

1. The per-link ceiling is today's `effectiveSendProfile({ remotePeers, limits, relayed, lowData })`, which composes peer-count profile, admin limit, relay limit and low-data with `clampVideoProfile`. Relay is per connection, as today.
2. The applied rung is the lower of the hint's rung and the ceiling profile's height. An `audio` ceiling still means no camera at all, as today.
3. The frame rate is the lower of the hint's cap and today's frame rate for that profile.
4. **Featured exception (#2464 only).** For a link with `feat: true`, step 1 uses `remotePeers: 1` instead of the real count. Admin, relay and low-data limits stay. Then a **sender total** applies: the sum of `maxBitrate` over all of this sender's camera links stays at or below the sum of today's per-link ceilings. While the sum is over, the sender lowers the highest featured link by one rung, repeating until the sum fits or every featured link is back at its normal ceiling. Non-featured links are never lowered by this rule; they are already at or below today. So a sender's uplink never rises above today's, and a pinned person gets a sharper picture paid for by the smaller tiles around them.
5. A link without a valid hint uses today's profile, untouched.

A viewer's own total stays below today's in small-tile layouts: a viewer features at most one person, and the other tiles in the filmstrip are small. Example, 4 people, docked: today 3 × 500 kbps = 1 500 kbps in; with a pin, 800 + 2 × 120 = 1 040 kbps.

## Sender apply

- `setParameters` on that connection's video sender only: `encodings[0].scaleResolutionDownBy` (capture height divided by rung height, at least 1), `maxBitrate`, `maxFramerate`, `active`. No new offer.
- **`on: false` sets `encodings[0].active = false`.** It never sets `track.enabled = false`: one camera track feeds every connection, so that would black out everyone. The audio sender is never touched.
- **Screen share.** When the video sender carries the screen track, only `active` follows the hint. Size, bitrate, frame rate and `contentHint` stay with the share code (#2462).
- **A browser that ignores `maxFramerate`** (seen in one WebKit build) keeps working: resolution and bitrate carry the saving. The sender does not read the value back and does not compensate. If `setParameters` rejects, the sender retries once without `maxFramerate`; if that also rejects, the link keeps its previous parameters, as today.
- **Coalescing.** Hints are stored per remote peer id. Applying runs through today's `scheduleEncodingRefresh` drain, so a burst of frames ends in one `setParameters` per link. At most 4 applies per second per link.
- **Lifetime.** A peer's hint is dropped when the peer leaves or its peer connection is replaced. The new connection starts with today's profile until a new frame arrives.

## Receiver reporting

- **Registry.** Each surface that shows a remote's video registers an element for that remote id with a `featured` flag: the stage tile (`MeetPeerTile`) and, in #2464, the mini player card. The registry derives one view per remote: `on` if any element is registered and the page counts as shown; size is the largest registered element (`getBoundingClientRect`, kept fresh with `ResizeObserver`); `feat` if any registered element is featured.
- **Shown is a layout fact, never a media fact.** A tile registers when it is mounted with playback for a remote stream, whether or not frames arrive and whether or not the camera is announced as on. If registration waited for frames, a paused link would never resume.
- **Not registering:** a tile with `omitPlayback` (the filmstrip copy of a pinned person) and a tile with `hideVideo` never register. So the filmstrip copy adds no link and no frame.
- **Debounce and hysteresis, per remote:**
  - Step up (off to on, a higher rung, featured on): send after 150 ms without further change.
  - Step down (a lower rung, on to off, featured off): send only after the lower state has held for 2 s. A rung change down also needs the need to fall 10% below the lower rung's threshold, so a tile resting on a boundary does not flap.
  - The rung comparison uses the same pure function the sender uses, so both sides agree on what is a step.
  - At most 4 frames per second per connection.
- **Re-send.** When the Meet data channel to a remote opens (also after a reconnect), the receiver sends its current view for that remote at once.
- **Before #2464**, the registry never reports `on: false`: a remote with no registered element simply gets no new frame.

## Not shown means audio only (#2464)

- **Hidden tab or window:** while `document.visibilityState` is `"hidden"`, every remote reports `on: false` (through the 2 s down hold, so a quick tab switch costs nothing). On `visibilitychange` to visible, every registered remote reports `on: true` through the 150 ms up path. The measured resume is about 140 ms to the first frame, inside the one second the Task asks for.
- **The hidden tab still sends.** Visibility changes only what the tab reports for receiving. Its own senders follow the hints of the other people.
- **Low-data suppression:** a tile with `hideVideo` does not register, so its remote reports `on: false`. Low-data mode now lowers received bytes, not only rendering. The video element can stay mounted; audio for that tile keeps playing.
- **Mini player:** when the stage is parked and the mini player card is visible, its preview subject registers with the card's size (a small tile, `feat: false`); every other remote reports `on: false`. The subject registers whenever the card is visible, even while it shows the avatar, for the same reason as above.
- **Picture-in-picture:** a remote video element that is the document's `pictureInPictureElement` counts as one small shown tile, also while the tab is hidden. Today only the self preview uses picture-in-picture, so in practice a hidden tab receives no video.
- **Pinned person:** the featured tile registers with `featured: true` and its large size; the sender applies the featured exception above.

## Speaker detection for #2465 (open choice)

Not needed for #2463 or #2464. Two sources exist:

- the per-peer audio levels the receiver already computes (`useMeetSpeechLevels`): no wire traffic, works with old clients, each receiver decides its own visible set;
- `vad` and `rank` messages on channel id 2 from #1097: one shared order for everyone, more traffic, needs the unreliable channel and a ranking protocol.

Recommendation for #2465: the local audio levels, because the visible set is a per-receiver decision and needs no agreement. #2465 confirms or changes this in its own spec update. The registry already supports it: a tile that #2465 does not mount, or mounts as an avatar with `hideVideo`, reports `on: false`.

## Technical constraints

- No `RTCPeerConnection` in controllers or components. Hint state and apply live in `meet-rtc-session.ts` and `meet-send-encoding.ts`; the receiver registry is plain TypeScript with a thin React hook.
- No SDP change and no renegotiation. Inbound SDP sanitising stays as it is.
- Chat stays reliable and ordered on id 1; a `view` frame is a few dozen bytes, so it does not delay chat.
- Hints never travel over HTTP. If the data channel is not open, no hint is sent and the sender keeps today's profile.

## Edge cases

- **Mixed clients.** An old sender ignores hints; a new receiver still shows avatars where it hides tiles, but receives video for them as today. An old receiver sends no hints; a new sender keeps today's profile on that link.
- **Peer joins or leaves.** The peer-count ceiling changes, so every link re-clamps on the next refresh; the hints themselves stay.
- **Relay pair switch.** Relay is read per connection on every refresh, as today, so a relayed link re-clamps without a new hint.
- **Camera off.** A hint never turns a camera on. `cameraOn` keeps its current meaning.
- **Admin ceiling `audio`.** No camera is sent, whatever the hint.
- **Encoder adapts below the cap** under poor bandwidth or CPU. The rung is a ceiling, not a target.
- **Window resize bursts.** The 150 ms debounce collapses them into one frame; one keyframe per resolution step is the measured cost.
- **Same person pinned by everyone.** The sender total keeps that person's uplink at today's level; their featured links share the room left by small tiles.
- **A hostile peer** can only change what its own link receives, within the sender's ceilings. A burst of frames is rate-limited and collapses to one apply.
