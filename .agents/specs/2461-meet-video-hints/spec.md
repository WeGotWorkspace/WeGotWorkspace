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
| `w`, `h` | integer | Requested tile size in CSS pixels, `1..8192`. Read only when `on` is `true`. |
| `dpr` | number | `window.devicePixelRatio`, finite, `0.5..4`. Read only when `on` is `true`. |
| `feat` | boolean | Optional, default `false`. `true` when this is the featured tile (a pinned person in the featured area). |

**The receiver never builds an invalid frame.** Before it sends `on: true`, it clamps `dpr` into `0.5..4` (browser zoom can push `devicePixelRatio` to 6 or 0.25) and `w` and `h` into `1..8192`. An element that measures 0 in either dimension (a layout transition) adds no size: the receiver keeps the last size it sent for that remote, or uses 1×1 if it has none. So a resume frame is never dropped by the sender's validation, and a link cannot stay paused because of zoom or a layout jump.

- **One frame describes one sender: the one it is sent to.** The receiver sends a separate frame on each connection. A sender never learns how the receiver shows anyone else.
- **The sender of a frame is the connection it arrived on.** The frame has no `from`, `to`, peer id or name field; any such field, and any unknown field, is ignored.
- **Size limit:** the raw JSON is at most 256 bytes. A longer frame is dropped before `JSON.parse`.
- **Invalid frame:** dropped. The last valid hint for that connection stays in force. Only a broken or hostile client can send one, because the receiver clamps its own values (above).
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
4. **Featured exception (#2464 only).** For a link with `feat: true`, step 1 uses `remotePeers: 1` instead of the real count, so the featured link can reach the 720 rung. Admin, relay and low-data limits stay per link, exactly as for every other link.
5. **Viewer total (#2464, enforced by the receiver).** The Epic's limit is the viewer's total: "without raising a viewer's total above today's". The receiver knows every link it receives, so it enforces this. Its budget is the number of remote people times the `maxBitrate` of `profileForPeerCount(remotePeers)` clamped by the admin limit from join (today's per-link profile without relay; relay only lowers it further). Whenever any link's view changes (a featured frame, a link turning on again, a filmstrip tile growing), the receiver adds, over every shown link, the bitrate of the rung it asks for, each non-featured rung first clamped by today's per-link profile; a link with `on: false` counts as 0. While the sum is over budget, it lowers the featured request one rung by reporting the largest size that maps to the lower rung. This lowering skips the 2 s down hold, so the total is never over budget while waiting. It never lowers a non-featured request for this. Because the sender may clamp further, the sum is an upper bound on what the viewer actually receives.
6. A link without a valid hint uses today's profile, untouched.

**Worked examples, docked layout, dpr 2, featured tile 491×720 CSS px, filmstrip tiles 121×76 CSS px:**

| People | Today, viewer in | With a pin, viewer in | Featured rung |
|---|---|---|---|
| 3 | 2 × 500 = 1 000 kbps | 800 + 120 = 920 kbps | 540 (today 360) |
| 4 | 3 × 500 = 1 500 kbps | 800 + 2 × 120 = 1 040 kbps | 540 (today 360) |
| 5 | 4 × 500 = 2 000 kbps | 800 + 3 × 120 = 1 160 kbps | 540 (today 360) |

The featured tile needs `min(720, 491 × 9/16) × 2 = 552` px, so 0.85 × 552 = 469 gives the 540 rung. A filmstrip tile needs `min(76, 68) × 2 = 136` px, so the 180 rung. In a wide layout the featured tile reaches the 720 rung: 4 people, 1 200 + 2 × 120 = 1 440 kbps, still under 1 500.

**What this costs the pinned person.** Their uplink is not capped by this work: if all viewers pin the same person, each of those links can reach the 720 rung (for example 5 × 1.2 Mbps at 6 people, against 5 × 500 kbps today). The Epic accepts this for a presenter, and the sender's browser still lowers quality when its own bandwidth estimate or CPU is short. A sender uplink budget that shrinks as viewers are added is a later #2461 item.

## Sender apply

- `setParameters` on that connection's video sender only: `encodings[0].scaleResolutionDownBy` (capture height divided by rung height, at least 1), `maxBitrate`, `maxFramerate`, `active`. No new offer.
- **`on: false` sets `encodings[0].active = false`.** It never sets `track.enabled = false`: one camera track feeds every connection, so that would black out everyone. The audio sender is never touched.
- **A per-link `audio` ceiling uses `active = false` too.** Today an `audio` relay ceiling on one relayed link sets `track.enabled = false` on the shared camera track and blacks out every link (`applyVideoSender`). Chunk C fixes this while it touches the code: only the instance-wide admin `audio` ceiling still disables the track.
- **Screen share.** When the video sender carries the screen track, only `active` follows the hint. Size, bitrate, frame rate and `contentHint` stay with the share code (#2462).
- **A browser that ignores `maxFramerate`** (seen in one WebKit build) keeps working: resolution and bitrate carry the saving. The sender does not read the value back and does not compensate. If `setParameters` rejects, the sender retries once without `maxFramerate`; if that also rejects, the link keeps its previous parameters, as today.
- **Coalescing.** Applying runs through today's `scheduleEncodingRefresh` drain, so a burst of frames ends in one `setParameters` per link. At most 4 applies per second per link.
- **Keyed by connection.** A hint is stored together with the peer connection whose data channel the frame arrived on (the dialer knows it when it reads the channel). At apply time, a hint whose connection is no longer the remote's current one is ignored, and it is deleted when the peer leaves. So a replaced connection starts with today's profile, and a frame that arrives early on the new connection is never wiped by the replacement.

## Receiver reporting

- **Registry.** Each surface that shows a remote's video registers an element for that remote id with a `featured` flag: the stage tile (`MeetPeerTile`) and, in #2464, the mini player card. The registry derives one view per remote: `on` if any element is registered and the page counts as shown; size is the largest registered element (`getBoundingClientRect`, kept fresh with `ResizeObserver`); `feat` if any registered element is featured.
- **Shown is a layout fact, never a media fact.** A tile registers when it is mounted with playback for a remote stream, whether or not frames arrive and whether or not the camera is announced as on. If registration waited for frames, a paused link would never resume.
- **Not registering:** a tile with `omitPlayback` (the filmstrip copy of a pinned person) never registers, so the filmstrip copy adds no link and no frame. Tiles with `hideVideo` are handled in #2464 (below); until then they register like any other tile, which keeps today's behaviour.
- **Debounce and hysteresis, per remote:**
  - Step up (off to on, a higher rung, featured on): send after 150 ms without further change.
  - Step down (a lower rung, on to off, featured off): send only after the lower state has held for 2 s. A rung change down from rung R to a lower rung L also needs `0.85 × need ≤ 0.9 × height(L)`, so a tile resting on a boundary does not flap. Stepping up from L to R needs only the normal rule, `0.85 × need > height(L)`.
  - The rung comparison uses the same pure function the sender uses, so both sides agree on what is a step.
  - At most 4 frames per second per connection.
- **Re-send.** When the Meet data channel to a remote opens (also after a reconnect), the receiver sends its current view for that remote at once.
- **Before #2464**, the registry never reports `on: false`: a remote with no registered element simply gets no new frame.

## Not shown means audio only (#2464)

- **Hidden tab or window:** while `document.visibilityState` is `"hidden"`, every remote reports `on: false` (through the 2 s down hold, so a quick tab switch costs nothing). On `visibilitychange` to visible, every registered remote reports `on: true` through the 150 ms up path. The measured resume is about 140 ms to the first frame, inside the one second the Task asks for.
- **Scrolled out of view:** a registered tile that the stage grid (`overflow-y: auto`) or the filmstrip (`overflow-x: auto`) has scrolled fully out of view counts as not shown. An `IntersectionObserver` on the registered element (root: the viewport, which includes the clipping of every scrolling ancestor) reports it. It goes through the same 2 s down hold, and back through the 150 ms up path, so scrolling past a tile costs nothing. Another element of the same remote that is in view, or in picture-in-picture, keeps the remote shown. The featured tile of a pinned person and the mini player card do not follow scrolling: they always count as in view. Without `IntersectionObserver` a tile always counts as in view.
- **The hidden tab still sends.** Visibility changes only what the tab reports for receiving. Its own senders follow the hints of the other people.
- **Low-data suppression:** a tile with `hideVideo` does not register, so its remote reports `on: false`. Low-data mode now lowers received bytes, not only rendering. The video element can stay mounted; audio for that tile keeps playing.
- **Mini player:** when the stage is parked and the mini player card is visible, its preview subject registers with the card's size (a small tile, `feat: false`); every other remote reports `on: false`. The subject registers whenever the card is visible, even while it shows the avatar, for the same reason as above.
- **Picture-in-picture:** a remote video element that is the document's `pictureInPictureElement` counts as one small shown tile, also while the tab is hidden. Today only the self preview uses picture-in-picture, so in practice a hidden tab receives no video.
- **Pinned person:** the featured tile registers with `featured: true` and its large size; the receiver applies the viewer total and the sender applies the featured exception above.

## Visible tiles and speakers (#2465)

**Speaker detection: decided.** The receiver's own audio levels (`useMeetSpeechLevels`, threshold `MEET_MINI_PLAYER_SPEECH_ON`). No wire traffic, works with old clients, and the visible set is a per-receiver decision that needs no agreement. `vad` and `rank` on channel id 2 stay reserved and unopened. Audio keeps flowing for every person, so a person on audio only is still heard and measured.

**Limit per device class.** The class comes from the width of the call stage, not the screen, so a narrow side column on a laptop counts as a phone. Below 640 CSS px: phone, 4 remote videos. Below 1024: tablet, 6. Otherwise desktop, 9. The self tile is extra. A featured remote (pinned person or presenter) is one of the slots; the local screen preview is not (it is not received). **Never hide exactly one person:** when the limit would leave a single remote without a slot, that person gets video too (`meetEveryoneFits`: up to the limit plus one, everyone is shown). So a phone shows everyone at 6 people in the call, and at 7 it shows 4 plus "+2 audio only". The same rule holds on every device class.

**Who gets a slot** (pure function `selectMeetVisibleTiles`, in claim order):

1. the pinned person and the remote presenter, always;
2. shown people who still hold their slot: heard in the last 4 s, or shown for less than 1.5 s;
3. people who have spoken for at least 500 ms (earliest turn first);
4. other shown people (nothing needs their slot, so nothing changes);
5. recent speakers, latest first;
6. everyone else in join order.

A pause shorter than 400 ms does not end a turn. Shown tiles keep join order, so tiles do not move when the set changes. The set is checked again every 500 ms while someone is audio only. All numbers live in `MEET_VISIBLE_TILES_TUNING` for #2466 to retune.

**Not shown means not mounted.** A person outside the set has no tile, so no element registers for them in the view registry and (with #2464) their link reports `on: false`: the sender pauses that video. Their audio plays from a hidden audio element on the stage.

**"+N audio only".** N is always 2 or more. People outside the set share one tile-sized chip at the end of the grid or filmstrip, with up to three overlapping avatars (a speaker waiting for a slot first, and the speaking ring when one of them talks). The chip opens a list with each person's state and a pin button; pinning gives that person a slot at once.

**Avatar until the first frame.** A remote tile shows the avatar until its video element reports a frame, so a resumed link never shows a black box.

**Screen share.** A remote share takes the featured area for every viewer, pinned or not (before, only a viewer who pinned the presenter saw it large). The presenter also keeps a small tile in the filmstrip (the camera is not sent during a share, so it shows the avatar, name, mic and speaking ring) and is never moved to the chip. The local share still wins over a remote one; a pin takes the featured area once no one shares.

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
- **Same person pinned by everyone.** Each viewer stays within its own total, but the pinned person's uplink can rise (see the featured exception). Their browser lowers quality on its own when bandwidth or CPU runs short.
- **Browser zoom or a layout jump.** The receiver clamps `dpr` and size into the wire ranges and never sends a 0 size, so the sender never drops a resume frame.
- **A hostile peer** can only change what its own link receives, within the sender's ceilings. A burst of frames is rate-limited and collapses to one apply.

## Removed since previous revision

- renamed Speaker detection for #2465 (open choice) → Visible tiles and speakers (#2465) because the choice is now made: receiver-local audio levels.
