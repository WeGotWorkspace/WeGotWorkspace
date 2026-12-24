Source: #2561 (body-hash: 18136a24)
Goal: WeGotWorkspace/Product#77

# Meet relay tree for a much-viewed sender

Technical design for a relay tree (cascade) in Meet video. It gets its own Epic under Goal WeGotWorkspace/Product#77, related to Epic #2461 (whose view hints it builds on). The Epic is filed as #2561 and this folder is its spec; the issue texts are kept in [tasks.md](./tasks.md).

The design comes from the spike on branch `spike/meet-cascade` (prototype, behind a local flag). It was measured with 6, 10 and 15 people on one machine with fake cameras. The numbers are quoted in [plan.md](./plan.md#what-exists).

## Goal

When many people show the same sender, that sender no longer encodes and uploads one stream per viewer. It sends one higher-quality stream to each of up to two **relays**: strong desktops in the call. Each relay forwards the picture to up to six **children**, sized to the view hint of each child. The sender keeps sending directly to the relays and to anyone who does not fit in the tree.

- Audio always stays direct.
- There is only one level: sender → relay → child.
- When a relay leaves or struggles, its children are back on direct video within about 1.5 s.
- Camera video comes first. Screen share through the tree, and forwarding encoded frames without a re-encode, are later Tasks.

In the spike at 10 people (camera, one pinned speaker):

- the speaker went from 7.3 Mbps and 56% CPU to 2.7 Mbps and 43%;
- every viewer got a sharper picture (371–540p at 29–34 dB, against 270p at 21 dB direct);
- there were no freezes;
- each relay hop added about 20–30 ms of delay.

## Non-goals

- A media server (SFU). The tree stays peer to peer; an optional SFU for very large calls is a separate question.
- A second level (relay → relay → child).
- Relaying audio.
- Phones or tablets as relays, and relays on a TURN pair.
- Screen share through the tree (Task "share", later) and encoded-frame forwarding (Task "encoded share", later). Until then, a share stays direct exactly as today.
- Turning the tree on by default. It stays behind the admin switch until the real-device measurements in #2466 are posted and reviewed (Task "default on").
- Camera without a re-encode: spike A rejected three quality lanes and accepted hybrid forwarding (large tiles get the uplift stream unchanged, small tiles a re-encode). That is Task 5 (#2566) in [tasks.md](./tasks.md), after Task 1.
- Screen share over the data channel with WebCodecs: later spike B in [tasks.md](./tasks.md), after the first build lands.
- Changes to view hints (#2463/#2464), the visible tile limit (#2465), or the screen share target (#2462).

## Affected packages

- packages/apps: `src/lib/rtc/session/` (relay slot on the media link) and `src/meet-core/src/` (planner, relay, child, wire frames).
- packages/api: one admin RTC setting, served in the Meet join payload next to the video limits; OpenAPI for both.
- packages/apps admin UI: one toggle row in the existing RTC settings.

## The switch

- **Admin RTC setting "Pass video on in large calls"** (the relay tree switch; the name avoids "relay", which the TURN row above uses), stored like the other RTC flags (`meet_relay_tree`), **default off**.
- It is served in the join result as `rtc.limits.relayTree: boolean`, next to `maxPeers`, `maxVideoProfile` and `maxVideoProfileRelay`.
- A client that does not get `relayTree: true` behaves exactly as today:
  - it adds no relay slot;
  - it sends no relay frames;
  - it ignores relay frames from others.
- A local `localStorage` override exists only in development builds, for e2e tests. It does **not** turn the tree on: only the admin switch does, so the e2e can prove that the switch alone keeps the tree off. It:
  - makes the browser eligible as a relay whatever its cores and pointer (CI runners have 4 vCPUs). A mobile user agent still never relays (#2816), so an e2e can play a phone;
  - injects an outgoing budget that fits R = 2.

  Production keeps the 8-core rule and the missing-budget rule below.

- **Default on** is a separate Task. It is gated on #2466 (real phones, real Safari, a real call of 7–8 people). That Task decides from those numbers whether K, R, F and the uplift change.

## Roles and words

- **Sender:** someone whose camera is on and whom more than K viewers show (`view` hint `on: true`).
- **Relay:** a viewer the sender has picked to forward its video.
- **Child:** a viewer that receives the sender's video through a relay.
- **Direct viewer:** a viewer that receives the sender's video on its own link, as today.

A person can be a relay for one sender and a child or direct viewer for another. One person relays for at most one sender at a time. This is enforced by the relay:

- **Once it accepts a non-empty `relay-plan` from sender S,** it sends `relay-cap {ok: false}` to every other peer, and `{ok: true}` only to S (still subject to the other cap rules). It drops a `relay-plan` from anyone else, except a sender of higher relay priority (below).
- **When two plans arrive before that cap update,** it keeps the first and drops the rest. The other sender's children fall back through the start timeout.
- **An empty plan from S** restores `{ok: true}` to every peer it qualifies for. `relay-cap` triggers a re-plan, so other senders pick it up again.

**Relay priority (#2816).** Every sender announces `relay-prio {p}` (0–3) to every remote: 2 for the current speaker or a featured (pinned) sender, plus 1 for a sender that cannot fan out (a phone or coarse pointer, a budget below direct video to every viewer, a CPU-limited encoder). A priority goes up at once and down only after 5 s. Shared logic: `src/lib/rtc/session/relay-priority.ts`.

- A relay that serves S also sends `{ok: true}` to a sender T of strictly higher priority, once it has served S for 5 s. Equal priorities never take a relay from each other.
- A plan from such a T is taken, break before make: the relay ends S's plan first (its slots are emptied, S hears `{ok: false}` and moves those children direct or to its other relay), then starts T's.
- A child that was in S's plan gets nothing on its RTP slot until S's empty plan arrives, at most 2 s: one slot carries one track per link, and the child shows it as the sender it last heard `relay-via` from.
- A phone or coarse-pointer device never relays.

## Rules (decided, from the spike)

| Rule                  | Value                                                                                                                                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kick in               | more than **K = 4** viewers show the sender's camera                                                                                                                                                                                        |
| Relays per sender     | **R = 2** by default; **1** when the headroom rule below does not allow 2; never more than 2 in this Epic                                                                                                                                   |
| Children per relay    | at most **F = 6**; viewers that do not fit stay direct                                                                                                                                                                                      |
| Uplift to a relay     | the top rung height within the admin `maxVideoProfile` (720p at 24 fps when the cap allows it), at **1.5 Mbps** `maxBitrate`. Only the rung height is clamped by the admin profile; the bitrate is the uplift, above the profile's 1.2 Mbps |
| Levels                | one                                                                                                                                                                                                                                         |
| Audio                 | always direct                                                                                                                                                                                                                               |
| Stall before fallback | **1 s** without a decoded relayed frame, or the relay link not connected                                                                                                                                                                    |
| Hold after fallback   | the child stays direct for **30 s**                                                                                                                                                                                                         |

All values live in one tuning object (`MEET_RELAY_TUNING`), so #2466 can retune them without touching logic.

**Headroom rule.** The sender only uses R relays when its outgoing budget fits them:

- the budget is `availableOutgoingBitrate` of the selected candidate pair, as the median over the last 5 s across its links;
- the cost is R × uplift, plus the bitrate the remaining direct links get today.

- R = min(2, eligible candidates, relays that fit the budget). So one eligible candidate with room for two gives R = 1.
- If no relay fits, there is no tree, and the sender stays as today.
- **No budget yet:** while there is no 5 s median of `availableOutgoingBitrate` (it is often missing early in a call, and with fake devices), there is no tree.

R = 3 was measured in the spike. It gave the same picture for 1.4–2 Mbps more sender uplink, so it is not offered.

## Who may relay

A viewer is a candidate only when all of these hold:

- It announced `relay-cap` with `ok: true`. A client sends that only when:
  - the admin switch is on;
  - its pointer is fine (`matchMedia("(pointer: fine)")`) and the user agent is not mobile;
  - it has at least 8 logical cores (`navigator.hardwareConcurrency`);
  - it is not in low-data mode;
  - it is not itself sharing a screen.
- Its link to the sender is connected and not on a TURN pair (`selectedPairIsRelay` is false). The sender cannot see relay → child links. Those are checked by the relay (see Relay).
- It shows the sender itself (its own hint for the sender is `on: true`). A relay must decode the sender's video anyway, so it should be someone who watches.
- Its last health report is good (below), and it was not dropped as a relay in the last 30 s. A candidate that is not relaying sends no health report; no report counts as good.

Among the candidates, the sender prefers people already relaying for it (sticky), then the lowest peer id (stable). Only viewers that sent `relay-cap` on their current connection can be children; an older client stays direct and its direct bitrate counts in the budget. Children are kept with their current relay where possible. New children go to the relay with the fewest children.

## Wire frames

New frame types on the existing Meet data channel (label `meet`, id 1, reliable and ordered), next to `view`.

The same rules apply as for `view`:

- each frame has `v: 1`, and any other version is ignored;
- the sender of a frame is the connection it arrived on;
- invalid frames are dropped;
- old clients ignore unknown types.

Each frame has a raw size limit, checked before `JSON.parse`.

| Frame          | Direction                                               | Body                                                         | Limit |
| -------------- | ------------------------------------------------------- | ------------------------------------------------------------ | ----- |
| `relay-cap`    | everyone → everyone, on channel open and on change      | `{ok}`                                                       | 64 B  |
| `relay-slot`   | link initiator → answerer, after the slot is negotiated | `{mid}`                                                      | 64 B  |
| `relay-plan`   | sender → relay                                          | `{kids: {<peerId>: <view>}, up}`; empty `kids` ends the role | 1 KB  |
| `relay-via`    | sender → child                                          | `{relay: <peerId> \| null}`                                  | 128 B |
| `relay-ok`     | child → sender                                          | `{relay: <peerId>}`                                          | 128 B |
| `relay-direct` | child → sender **and** child → its relay                | `{why: "stall" \| "link" \| "start", sender: <peerId>}`      | 128 B |
| `relay-health` | relay → sender, every 2 s while relaying                | `{lim: "none" \| "cpu" \| "bandwidth" \| "other", enc}`      | 96 B  |
| `relay-prio`   | sender → everyone, on channel open and on change        | `{p: 0..3}` (#2816)                                          | 64 B  |

Notes:

- `relay-ok.relay` names the relay the child now plays. The sender acks only when it matches the relay it last named for that child. `relay-direct.sender` names the camera owner whose tree the child left. One tab can be a camera sender and a relay at the same time, so the receiver acts only in the tree the frame names: as the sender when `sender` is itself, as the relay when it relays for `sender`. The sender of a frame is still the connection it arrived on; these fields only say which tree it is about.

- `<view>` in `relay-plan` has the same shape and ranges as the `view` frame body (`on`, `w`, `h`, `dpr`, `feat`). The sender copies the child's last valid view for itself. `up` is the uplift `maxBitrate` the relay may expect.
- `enc` in `relay-health` is the number of relay slots that are **forwarding a track**: the slot's sender has a track and its encoding is active. A relay slot exists on every link once both sides have sent `relay-cap`, and `replaceTrack(null)` does not clear `active`, so idle slots are never counted. The relay's own camera links are not counted either: in a gallery call the camera goes to everyone who shows the relay.
- Peer ids are call peer ids, as in signaling. A `relay-plan` names at most F children. A child id that is not in the call, or is the relay itself, is dropped.

**Trust:**

- **The relay forwards only one sender's video:** the sender whose connection the `relay-plan` arrived on. A plan cannot name another source.
- **A child accepts relayed video for sender S only:**
  - from the relay S named in a `relay-via` that came over S's own connection;
  - and only on that relay's relay slot.

  A relay cannot appoint itself.

- **A relay sees the sender's video in the clear,** as it already does as a viewer. It could alter frames it forwards, and the child cannot prove the content. That is accepted within a call. Relays never see a link they are not part of.

## Relay slot on the media link

Every forwarded picture travels on one extra video transceiver per link: the **relay slot**. It is separate from the camera and share slots, so relaying never touches the relay's own camera.

- **The slot is only added when both sides want it.** Each side sends `relay-cap`, also with `ok: false`, to say that it understands relay frames. Once both sides have sent one, the link's initiator adds a `sendrecv` video transceiver with its own stream id (`wgw-relay`) and makes one new offer on the live connection (`createOffer()`, no `iceRestart`, no `removePeer`). That is the path `restartPeerIce` already uses for an ICE restart. The answerer applies it with `acceptMeshOffer` on the current connection.
- **Mixed versions:** with the switch off, or with an old client on either side, no slot is added. The link stays byte for byte as today, and an old client never sees an extra track.
- **Slot identity:** after negotiation, the initiator sends `relay-slot {mid}`. Both sides then know the slot by `mid`, never by position.
- **Rules for the slot:**
  - `ontrack` keeps the slot's track out of the person's remote stream;
  - `mediaSenderFor` never returns the slot;
  - the video sender apply (`applyPeerVideoSenders`) never touches the slot's sender.
- **A relay fills the slot** with `replaceTrack(<sender's received video track>)`. That needs no offer. It empties the slot with `replaceTrack(null)`.

## Sender (planner)

- **Re-plans** every second and at once on:
  - a `view`, `relay-cap`, `relay-ok`, `relay-direct` or `relay-health` frame;
  - a peer leaving;
  - a pair turning relayed;
  - the camera turning on or off.
- **Sends `relay-plan` and `relay-via` only when they change.**
- **Uplift on a relay link:** that link's video sender gets the top rung within `maxVideoProfile` at `MEET_RELAY_TUNING.upliftBps`. The admin cap always wins; uplift never raises the rung above it. A relay is never on a TURN pair, so `maxVideoProfileRelay` does not apply to it.
- **Make before break:** a child's direct link keeps today's parameters until that child sends `relay-ok`. Only then does the sender treat that child's direct link as `on: false` (`active = false`). On `relay-direct`, the sender restores that link's own hint at once, then holds the child direct for 30 s. When the child leaves the plan for another reason (camera off, a share, four or fewer viewers, a budget miss), the sender restores the hint at once with no hold, matching the child's own rule for `relay-via {relay: null}`; the next plan may include the child again.
- **Relay health:** the sender drops a relay from the plan when it sees either of these for more than 5 s:
  - `lim` is `cpu`;
  - `enc` (slots forwarding a track) is more than the number of children the sender planned for that relay (a leaked forward). Idle relay slots do not count.

  A dropped relay's children are re-planned to the other relay if it has room, else they go direct. On the tick that drops a relay, no new relay is picked. A dropped relay is not picked again for 30 s.

- **A relay leaves or turns relayed:** re-plan at once. Its children see their own stall timer fire first in most cases.
- **The sender's camera turns off:** an empty `relay-plan` to every relay and `relay-via {relay: null}` to every child.

## Relay

- **On `relay-plan`:** for each child, put the sender's received camera track on the relay slot of the link to that child. Apply the child's encoding with `setParameters`:
  - rung and frame rate from `hintEncodingForView(childView, ceiling)`;
  - the ceiling is today's `effectiveSendProfile` for the relay → child link, with the featured exception;
  - `scaleResolutionDownBy` = received frame height ÷ rung height, at least 1.
- **A child that left the plan** gets `replaceTrack(null)` on its slot.
- **A planned child whose link is down, or whose selected pair is TURN,** gets `replaceTrack(null)` and no encode. That child falls back through its start timeout and sends `relay-direct`.
- **One sender only:** the relay applies the cap rules in "Roles and words" (`relay-cap {ok: false}` to everyone but S, plans from others dropped).
- **On `relay-direct` from a child:** `replaceTrack(null)` on that child's slot **at once**, without waiting for a new plan. This is the fix for the spike's one unstable run: relays kept encoding for children that had already fallen back, and with direct encodes added at the sender, both sides spiralled.
- **Every 2 s while relaying:** send `relay-health`. It is read from `getStats()` outbound-rtp on the relay slots that are forwarding a track (sender has a track, encoding active); idle slots are skipped. `lim` is the majority `qualityLimitationReason` over those slots for the last 2 s, and `enc` is the number of those slots.
- **The relay keeps showing the sender as before.** Its own receive link from the sender is the uplifted stream.

## Child

- **On `relay-via {relay: R}`:** watch the relay slot on the link to R.
  - Once relayed frames decode (`framesDecoded` rises), swap the video track inside the sender's remote stream for the relayed track and send `relay-ok`. The tile keeps showing the sender; only the source of its picture changed.
  - Then re-bind the video elements of that stream so the browser picks up the new track.
- **Fallback:** when the link to R drops, or no relayed frame has decoded for 1 s, or none arrived at the start:
  - The start timeout is 5 s. It runs only once the link to R is connected (at `relay-via`, or later when that link comes up), and starts again once when R's frames stream for this sender first shows up, so the first keyframe gets the whole 5 s. At call start both can take seconds (#2728); the child shows direct video meanwhile.
  - Whatever restarted it, the child falls back 15 s after `relay-via` (`startMaxMs`).
  - swap the direct track back;
  - send `relay-direct` to the sender and to R;
  - ignore relay roles for this sender for 30 s.
- **On `relay-via {relay: null}`:** swap back without a hold.
- **The child's `view` frames keep going to the sender as today.** The sender forwards the child's view in `relay-plan`, so a child that resizes or hides the tile is followed by its relay.

## Edge cases

- **The sender leaves:** relays and children drop the role with the peer, through the normal leave path.
- **A relay leaves:** its children fall back on their stall timer (measured 1.1–1.4 s freeze, once 2.3 s) and the sender re-plans.
- **A child unpins or hides the sender:** its `view` turns `on: false`, the sender drops it from the plan, and the relay empties its slot. No video flows to it, exactly as with hints today.
- **The sender starts a screen share:** this Epic's first Task leaves shares direct. The tree for that sender ends (empty plans) while the share is live, and starts again from scratch afterwards.
- **ICE restart or connection replaced:** a relay slot belongs to its peer connection. A replaced connection has no slot until both sides have sent `relay-cap` again.
- **One eligible candidate:** R = 1 if it fits the budget. **No candidate, no budget yet, or room for none:** no tree. The sender stays as today.
- **Low-data viewers:** they never relay. As children they are served like any other child, with their own small view.
- **Every frame ignored:** a client that ignores every relay frame (old or switch off) stays a direct viewer, because it never sends `relay-ok`.

## Measured costs to accept (spike)

- **Relays carry the cost:** about 40–58% of a core each at 10 people (re-encoding per child), and 2.2–3.3 Mbps up.
- **Total CPU over the room does not go down.**
- **One hop adds** about 20–30 ms of delay, and moves video that much further from audio sync. Chrome lip-syncs only within one connection, and audio stays direct.
- **A relay that leaves** freezes its children for about 1.2 s.
