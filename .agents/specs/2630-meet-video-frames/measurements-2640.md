# Video frames measurements (#2640)

Results for the release gate of the frames path (Epic #2630), taken on 2026-12-08 and
2026-12-09 on one Mac, and on 2026-12-10 with two Android phones over USB. Not in this file
yet, left open for later with devices and people:

- iPhone rows, and the Redmi A5 (the Android worst case);
- the 7–8 person call with real people.

Release bars from #2640: lip sync within ±30 ms, delay p95 ≤ 120 ms, 0 freezes at 10 people
steady, ≥ 25 fps.

## Summary against the release bars

| bar | 10 people steady | 12 people steady | verdict |
|---|---|---|---|
| lip sync ±30 ms | child +2 to +3 (worst 13) | child 0 to +2 (worst 11) | met |
| delay p95 ≤ 120 ms | child 98 (VP8), 100 (VP9) | child 96 (VP8), 101 (VP9) | met |
| 0 freezes | 0 | 0 | met |
| ≥ 25 fps | median 27, lowest viewer 21–22 | median 26–27, lowest viewer 22 | median met, lowest viewer missed |

Misses and limits, in short:

- **fps:** the lowest viewer in each call sits at 21–22 fps. All 10–12 browsers share one Mac
  (load 10–35), so this is pessimistic, but it is still below the bar.
- **Loss and slow phases:**
  - 10% loss: 1–7 freezes per call, ~20 fps.
  - Slowed child: stays on its relay at 10–16 fps, with no step down. #2727 adds a step down;
    see "Slowed child after #2727" below.
- **Firefox as speaker:**
  - On main, no tree formed in a 5 person call.
  - With a forced budget, its frames children sit at p95 120–131 ms, at or over the bar.
- **Firefox as frames child:** 18–24 fps, under the bar.
- **Safari:** delay not measured.
- **Android phones** (Galaxy A23 5G and Galaxy A06; see "Android phones over USB"):
  - As pinned viewer: 27–30 fps and 0 freezes, but delay p95 198–412 ms, and the A23 runs hot
    (thermal 2–3, big cores capped).
  - With several video tiles (grid, or a 4–8 tile limit): 86–98% busy, 1–14 freezes per run,
    up to 37 s long.
  - As speaker: viewers get 5–8 fps with 65–110 freezes; the frames carrier falls back to RTP.
  - An H.264 path would not fix the speaker case on these phones (see "H.264 probe").

## Setup

- One Mac (Apple silicon, 24 GB) runs every browser in the call, against a development build
  (edge settings, frames on), on main with #2638, #2699, #2707 and #2708 in for the 10 and
  12 person runs. In a real call each person has their own computer, so CPU and fps here are
  shared and pessimistic.
- Headless Chromium 1255 with fake devices for the people in the call. Real Firefox 161.0 /
  161.0.1 over WebDriver BiDi, real Safari 26.6.2 over safaridriver.
- Power: each run logs `pmset -g batt` before and after. All 10 and 12 person runs are on AC.
  The Safari runs are on battery (20% → 15%), where they stopped.
- Machine load is noted per run. Runs disturbed by other work on the Mac were repeated (a
  nightly job ran Chromium at the same time as one 12 person attempt).
- Specs: `packages/apps/e2e/meet-video-frames-measure.spec.ts` (10 and 12 people) and
  `packages/apps/e2e/meet-video-frames-real-browser.spec.ts` (real Firefox and Safari). Both
  are skipped unless asked for; the header of each spec lists its switches.

## How delay and lip sync are measured

The probe is `packages/apps/e2e/helpers/meet-latency.ts`, the same one as #2562.

- The speaker's camera carries a wall-clock barcode. Each viewer decodes it from the frames
  it shows, so delay runs from drawing to display.
- The speaker's microphone beeps at each whole second. Each viewer marks the beep at a
  Web Audio tap.
- "Lip sync" is video delay p50 minus audio delay p50. Below zero means video arrives before
  audio. The Web Audio tap sits before the output device, so the probe does not see output
  latency; the carrier's own report (`lip.sync.lipSync`) is listed next to it.
- A freeze is a gap of more than 500 ms between shown frames on one viewer.

## 10 and 12 people on one Mac

One speaker (camera on), everyone else a viewer with camera off, the speaker pinned. The tree
puts 2 relays under the speaker; relays show the speaker's direct RTP and forward frames to
their children. "rtp" is the re-encode tree from #2562 on the same day, for comparison.

Phases, each after the call settles:

- `steady`: 20 s, no fault.
- `loss`: 20 s with 10% loss on the speaker's outgoing frame links. The relays forward what
  arrives, so their children see that loss too.
- `slow`: 20 s with one relay's link to one child capped at 250 kbps.
- `pause`: one relay's links cut for 2 s, observed for 8 s.

### Delay and lip sync per hop (ms)

| people | carrier | phase | relay p50 / p95 | child p50 / p95 | child lip sync probe (worst) | carrier lip sync (worst) |
|---|---|---|---|---|---|---|
| 10 | VP8 | steady | 39 / 59 | 77 / 98 | −2 (13) | 3 (6) |
| 10 | VP8 | loss | 39 / 62 | 78 / 97 | 0 (9) | 5 (6) |
| 10 | VP8 | slow | 38 / 61 | 78 / 503 | 1 (93) | 3 (103) |
| 10 | VP8 | pause | 53 / 95 | 76 / 96 | −6 (10) | 4 (6) |
| 10 | VP9 | steady | 38 / 66 | 81 / 100 | 3 (10) | 2 (5) |
| 10 | VP9 | loss | 38 / 65 | 81 / 101 | 7 (10) | 3 (4) |
| 10 | VP9 | slow | 38 / 71 | 83 / 209 | 2 (70) | 2 (88) |
| 10 | VP9 | pause | 55 / 95 | 87 / 103 | −5 (5) | 2 (2) |
| 10 | rtp | steady | 23 / 39 | 29 / 48 | −41 (69) | – |
| 12 | VP8 | steady | 38 / 61 | 78 / 96 | 2 (7) | 3 (6) |
| 12 | VP8 | loss | 39 / 61 | 79 / 98 | 3 (8) | 4 (11) |
| 12 | VP8 | slow | 39 / 61 | 79 / 423 | 4 (73) | 3 (58) |
| 12 | VP8 | pause | 44 / 61 | 80 / 99 | 0 (12) | 3 (6) |
| 12 | VP9 | steady | 16 / 27 | 80 / 101 | 0 (11) | 3 (7) |
| 12 | VP9 | loss | 17 / 28 | 80 / 100 | 3 (7) | 3 (6) |
| 12 | VP9 | slow | 16 / 28 | 80 / 123 | 3 (470) | 4 (444) |
| 12 | VP9 | pause | 23 / 87 | 78 / 100 | 7 (9) | 2 (4) |
| 12 | rtp | steady | 21 / 35 | 27 / 41 | −55 (71) | – |

Relays show the speaker's direct RTP, so their lip sync is the browser's own RTP sync
(−39 to −72 ms here), not the carrier. In the slow phase the child p95 and the worst lip sync
come from the slowed child alone.

### Smoothness, CPU and bitrate

CPU is ms of CPU per second per browser (1000 = one full core). Bitrate in kbps.

| people | carrier | phase | load | codec | fps lowest / median | freezes | longest gap | speaker CPU | relay CPU | speaker up | relay up | child in |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 10 | VP8 | steady | 10–11 | VP8 640×360 | 21.1 / 27.4 | 0 | 164 | 670 | 626 | 1399 | 1461 | 433 |
| 10 | VP8 | loss | 12–14 | VP8 640×360 | 19.8 / 21.5 | 1 | 500 | 621 | 591 | 1358 | 1239 | 370 |
| 10 | VP8 | slow | 11–13 | VP8 640×360 | 15.7 / 27.2 | 0 | 179 | 600 | 569 | 1445 | 1440 | 429 |
| 10 | VP8 | pause | 10 | VP8 640×360 | 19.6 / 23.5 | 3 | 1399 | 646 | 567 | 1935 | 795 | 454 |
| 10 | VP9 | steady | 11–12 | VP9 960×540 | 21.6 / 27.2 | 0 | 184 | 679 | 648 | 1819 | 2138 | 714 |
| 10 | VP9 | loss | 10 | VP9 960×540 | 19.6 / 20.1 | 5 | 536 | 665 | 602 | 1694 | 1695 | 583 |
| 10 | VP9 | slow | 9–14 | VP9 960×540 | 10.7 / 26.9 | 0 | 241 | 679 | 631 | 1785 | 1982 | 657 |
| 10 | VP9 | pause | 12–13 | VP9 960×540 | 20.1 / 22.5 | 4 | 1260 | 697 | 588 | 2519 | 906 | 774 |
| 10 | rtp | steady | 12–17 | RTP | 20 / 20.2 | 0 | 312 | 1068 | 776 | 1436 | 1305 | 369 |
| 12 | VP8 | steady | 12 | VP8 640×360 | 22.2 / 27.3 | 0 | 162 | 663 | 651 | 1404 | 1888 | 472 |
| 12 | VP8 | loss | 10–11 | VP8 640×360 | 20 / 20.7 | 4 | 521 | 659 | 648 | 1375 | 1594 | 406 |
| 12 | VP8 | slow | 13–19 | VP8 640×360 | 15.7 / 26.5 | 0 | 163 | 671 | 673 | 1401 | 1814 | 463 |
| 12 | VP8 | pause | 19–20 | VP8 640×360 | 19.8 / 22.8 | 5 | 1339 | 730 | 629 | 2032 | 990 | 513 |
| 12 | VP9 | steady | 29–35 | VP9 960×540 | 21.9 / 25.8 | 0 | 207 | 820 | 748 | 1771 | 2713 | 673 |
| 12 | VP9 | loss | 28–35 | VP9 960×540 | 19.5 / 19.9 | 7 | 520 | 805 | 746 | 1660 | 2165 | 555 |
| 12 | VP9 | slow | 29 | VP9 960×540 | 10.6 / 25.7 | 0 | 228 | 817 | 749 | 1778 | 2557 | 644 |
| 12 | VP9 | pause | 25–26 | VP9 960×540 | 19 / 22.1 | 5 | 1241 | 876 | 720 | 2837 | 1245 | 681 |
| 12 | rtp | steady | 14–19 | RTP | 21.5 / 22.1 | 0 | 163 | 833 | 748 | 1479 | 1374 | 372 |

Load is the 1-minute load average during the phase; nearly all of it is the call's own
browsers on this one Mac.

### Faults

| people | carrier | slowed child: fps / longest gap / still on relay | cut relay's children: longest gaps (ms) / back on direct |
|---|---|---|---|
| 10 | VP8 | 15.7 / 179 / yes | 1320, 1399, 1321 / 3 of 3 |
| 10 | VP9 | 10.7 / 241 / yes | 1081, 1260, 1200, 1221 / 4 of 4 |
| 12 | VP8 | 15.7 / 163 / yes | 1339, 1260, 1240, 1321, 1260 / 5 of 5 |
| 12 | VP9 | 10.6 / 228 / yes | 1101, 1160, 1241, 1200, 1119 / 5 of 5 |

Key-frame recovery after loss (median time from a key ask to the key shown): 60–61 ms.

### Notes on the 10 and 12 person runs

1. **Steady meets the bars at 10 and 12**, except the fps of the lowest viewer (21–22).
   The median viewer is at 26–27 fps.
2. **Frames against the re-encode tree:**
   - Frames children are ~50 ms later than re-encode children (p95 96–101 against 48 at
     10 people).
   - Frames are in lip sync, where the re-encode children are −41 ms (worst 69).
   - The speaker uses ~35% less CPU (~670 against 1068 ms/s at 10 people).
   - Frames reach more fps on this Mac (median 27 against 20).
3. **A slowed child stays on its relay** at 10–16 fps, longest gap under 250 ms. That is not
   a freeze, but it is under 25 fps. It neither stepped down to the small rung (#2638) nor
   left for direct video in the 20 s window. #2727 adds a rule for this; see "Slowed child
   after #2727" below.
4. **A 2 s relay cut costs its children one freeze of 1.1–1.4 s.** Every child came back on
   direct video.
5. **Children fell back to direct at join** (`relay-direct` with `why=start`) when the first
   frames took longer than the start timeout:

   | call | VP8 | VP9 |
   |---|---|---|
   | 10 people | 0 | 4 |
   | 12 people | 2 | 8 |

   They rejoined the tree later, so the phase rows still count 6–9 children. The VP9 12 person
   call ran at load 29–35.
6. **The encode-cost gate moved no speaker** in these 8 frames calls. VP8 started at 640×360
   and VP9 at 960×540, and both stayed there.

## Audio output correction (#2636)

The frames lip sync holds video until the matching audio plays. Its audio estimate comes
from receiver stats plus a per-browser correction (`audioCorrectionMs`). The lip sync harness
(`frames-lip-sync-harness.ts`) also records, per beep, when the audio was actually heard at
the Web Audio tap. The gap is heard minus estimated, in ms, on AC unless marked.

| browser | runs | gap per run | median |
|---|---|---|---|
| Chrome 158 (real) | 3 | 24.7, 15.5, 18.8 | ~19 |
| Chromium (headless) | 6 | 18.2, 24.5, 20.7, 18.2, 22.6, 11.6 | ~19 |
| Firefox 161.0 (real) | 3 | 14.5, 11.5, 14.0 | ~13 |
| Safari 26.6.2 (real, battery) | 3 | −14, −2, −3.7 | ~−3 (with the 60 ms correction in) |

Safari's approved 60 ms holds. The Chrome and Firefox values went in with #2708. With them in,
the probe and the carrier agree in the 10 and 12 person calls (child probe 0 to +3 against
carrier +2 to +5). Before #2708, the probe showed −17 to −19 where the carrier said +2 to +4.

## Codec probe (real browsers, canvas source, AC)

Software encoders only on this Mac (no hardware VP8/VP9 encoder offered). Times in ms.

| browser | VP8 360p enc p50/p95 | VP8 720p | VP9 360p | VP9 720p | decode p50 |
|---|---|---|---|---|---|
| Firefox 161.0 | 2 / 4 | 6 / 8 | 5 / 7 | 9 / 12 | ≤ 3 |
| Chrome 158 | 5.6 / 6.7 | 6.3 / 8.2 | 7.7 / 10.2 | 8.3 / 11.5 | ≤ 1.8 |

## Real Firefox 161 in a 5 person frames call (AC, load 2–6)

5 people, Firefox at place 2 (speaker) or 5 (viewer), the tree on from 2 viewers
(`wgw.dev.meetRelayKickIn`). These runs were on the wiring branch before #2699 merged.

| Firefox as | how it sees video | delay p50 / p95 | fps | freezes | lip sync probe / carrier |
|---|---|---|---|---|---|
| viewer, picked as relay | direct RTP | 16 / 31 | 23.2 | 0 | −103 / – |
| viewer, frames child | frames via a Chromium relay | 81 / 101 | 23.6 | 0 | +20 / +3.4 |
| viewer, frames child | same | 70 / 92 | 22.4 | 0 | +2 / +3.3 |
| viewer, frames child | same | 74 / 95 | 18.4 | 0 | +14 / +3.4 |

Firefox as speaker, Chromium viewers (dev budget override, see finding 1):

| run | encode p90 (gate) | frames children p95 | fps | freezes | lip sync | direct viewers p95 |
|---|---|---|---|---|---|---|
| 1 | 4 ms | 125, 131 | 25 | 0 | +22, +10 | 57, 77 |
| 2 | 3 ms | 127, 125 | 24.6 | 0 | +12, +26 | 82, 82 |
| 3 | 4 ms | 120, 126 | 24.9 | 0 | +23, +1 | 66, 81 |

On main with #2699 (send-rate budget fallback), Firefox 161.0.1, AC, load 2–4, no dev budget:

| run | tree | codec | viewers (all direct) p95 | fps | freezes | lip sync probe |
|---|---|---|---|---|---|---|
| 1 | none | VP8 960×540 | 63, 63, 72, 95 | 21.4–22.1 | 0 | −7 to −29 |
| 2 | none | VP8 960×540 | 69, 77, 81, 95 | 21.9–22.5 | 0 | −2 to −33 |

With the dev budget, a Firefox speaker in the same 5 person setup builds a tree. Without it,
even on main, it does not (2 of 2 runs). The fallback budget is what Firefox sends right now.
In a 5 person call that is enough for everyone, so the planner may be keeping the call direct
on purpose. Whether a Firefox speaker builds a tree at 10 or more people was not measured: the
real-browser spec has 5 people.

Findings:

1. **Firefox reports no `availableOutgoingBitrate`** on the selected candidate pair
   (161.0 and 161.0.1). Before #2699, a Firefox speaker therefore never built a tree.
   #2699 adds a send-rate fallback for this case. On main a Firefox speaker in a 5 person
   call still stays direct (see above).
2. **Firefox as sender adds ~40 ms.** Firefox 161 has no `MediaStreamTrackProcessor` (page or
   worker) and cannot transfer a track, so capture goes through a hidden video element
   (`requestVideoFrameCallback` + `new VideoFrame(video)`). Children of a Firefox speaker sit
   at p95 120–131 against 96–101 for a Chromium speaker.
3. **Firefox as frames child shows 18–24 fps**, where Chromium children in the same calls
   show ~28. The render path is `canvas.captureStream(30)`, a free-running 30 Hz sampler
   against ~30 fps draws. A trial with `captureStream(0)` and `requestFrame()` per draw
   painted nothing in Firefox, so the cause is likely but not proven.
4. Firefox decodes VP8 and VP9. Firefox's own direct RTP sync is −103 ms (audio p50 119 ms
   against ~70 in Chromium): that is Firefox's RTP path, not the carrier.
5. Firefox held `enumerateDevices()` until the page had focus, and the Meet join awaited the
   device list, so a Firefox window without focus never finished the join. Fixed in #2707.

## Real Safari 26.6.2 (battery, 20% → 15%)

WebKit marks a covered window `hidden` and throttles its timers to about once a second, so each
Safari run brought a small window to the front. Runs stopped at the 20% battery line, and
Safari was not rerun later because the screen may be locked overnight.

- **Audio correction:** with the approved 60 ms in, heard minus estimate is −14, −2 and
  −3.7 ms. The 60 ms holds.
- **Safari as frames child:**
  - VP8 frames came via a Chromium relay; Safari decodes VP9 too.
  - 2544 frames shown, carrier lip sync +1.2 ms.
  - The probe could not count frames: Safari leaves `totalVideoFrames` at 0 for a
    `VideoTrackGenerator` track. Delay p95 not measured. The spec now reads the carrier's
    own shown count for such a video (`safariShownFramesInit`); it has not been run since.
- **Safari as speaker:**
  - The tree forms (Safari reports an outgoing budget).
  - VP8 960×540, encode p90 2 ms.
  - Chromium viewers 28–30 fps, 0 freezes.
  - Delay not measured: the synthetic camera Safari needs here carries no barcode.

## Encode-cost gate

How often a sender left its first step during the measured window:

| sender | calls | left first step |
|---|---|---|
| Chromium speaker, 10 and 12 people | 8 | 0 |
| Chromium speaker, Firefox calls | 7 | 1 (960×540 p90 14.9 ms → 640×360, at load 9) |
| Firefox speaker | 3 | 0 (encode p90 3–4 ms against the 13.3 ms limit) |
| Safari speaker | 1 | 0 (encode p90 2 ms) |

## Android phones over USB (2026-12-10)

One phone at a time joins a call of Chromium tabs on the Mac. The phone's own Chrome is driven
over USB (`adb forward` to Chrome's DevTools, `adb reverse` so the app is on `localhost`, a
secure context). Nobody taps the phone during a run.

- **Build:** a production bundle of main at `cf1e046` (with #2751, #2762 and #2763) served by
  `vite preview`, with the dev hooks kept (`import.meta.env.DEV` defined true) so the stats can
  be read. The vite dev server made the phone's main thread too slow to read (1.3–2.7 s per
  call into the page), and it would have measured React's dev mode, not Meet.
- **The phone in the call:** Chrome as it comes, the phone's real camera and microphone, wifi.
  As viewer it is the last person to join, so it is a frames child of a relay when there is a
  tree. As speaker it is the second person to join, so it gets the barcode camera and the beep.
  Everyone else's camera is off unless a row says otherwise.
- **Phone CPU:** from `/proc` over adb. "Call CPU" is the call tab's renderer plus Chrome's
  browser and GPU processes, in cores (1000 ms/s = one core fully busy). "Busy" is the share of
  all 8 cores that is busy, so other apps count too.
- **Heat:** Android's thermal status (0 none, 1 light, 2 moderate, 3 severe), the SoC and skin
  sensors, and the big cores' frequency cap, logged every 10 s.
- **Clock:** the phone's clock was 432 ms off the Mac's. The delay probe now corrects for the
  offset, measured over DevTools before each run (best of 15 round trips, 9–12 ms).
- **Shown fps and freezes on the phone:** from `requestVideoFrameCallback` on the speaker's tile
  (frames the compositor presented). The 20 ms sampler used on the Mac reads a busy phone's
  main thread as freezes. "Quiet" is a 20 s window before the probes start, with nothing reading
  the page.
- **Power:** both phones charge over USB, so battery drain is not measured. The Mac ran on
  battery from 33% down to 24% for the first runs, then on AC.
- **Silent runs:** the phone's media volume is 0 and the Mac tabs run with `--mute-audio`. The
  probes read the received audio track, so this changes nothing measured.
- Not run on the phones, by the lead's plan change: 12 people, a screen share seen on the phone,
  and the phone as a relay child on a throttled link.

Specs: `packages/apps/e2e/meet-video-frames-measure.spec.ts` with `WGW_MEET_MEASURE_PHONE`
(header lists the switches) and `packages/apps/e2e/meet-webcodecs-phone-probe.spec.ts`.

### Galaxy A23 5G (SM-A236B), the strongest of the three phones

Snapdragon 695 (6 × 1.8 GHz + 2 × 2.2 GHz), 3.4 GB RAM, Android 14, Chrome 126. VP8 and VP9
encode in software only. VP9 decode is in hardware, VP8 decode in software (see the probe below).

**Against the bars, the A23 misses all but freezes in the easy case:**

| bar | phone as pinned viewer, 6–10 people | phone in the grid or with 4–8 tiles | phone as speaker |
|---|---|---|---|
| lip sync ±30 ms | probe −22 to −51 (video first); carrier −7 to +12 | not measurable in most runs | – |
| delay p95 ≤ 120 ms | 226–412 | 221–1414 | viewers 1036–1251 |
| 0 freezes | 0 | 1–6 per run, up to 26 s long | 89–110 per run on the viewers |
| ≥ 25 fps | 27–30 | 8–25 | viewers 5–6 |
| no device runs hot | thermal 2–3, big cores capped at 1.65 GHz | thermal 2–3 | thermal 1–2 |

**Pinned viewer.** The speaker is pinned on the phone, so the phone asks for the main rung
(960 × 540). The other tiles play whatever the phone's layout shows.

| people | carrier | hop | tiles playing | shown fps quiet / phase | freezes | delay p50 / p95 ms | lip sync probe / carrier ms | call CPU (cores) | phone busy | thermal, SoC °C |
|---|---|---|---|---|---|---|---|---|---|---|
| 6 | VP9 | frames child | 6 | 29.7 / 29.9 | 0 | 200 / 286 | −39 / −7 | 4.8 | 84% | 2, 51 |
| 6 | VP8 | frames child | 6 | 29.9 / 29.9 | 0 | 175 / 294 | −51 / +4 | 4.2 | 78% | 2, 50 |
| 10 | VP9 | frames child | 4 | 30.0 / 29.9 | 0 | 156 / 226 | −31 / +1 | 3.8 | 54% | 2, 48 |
| 10 | VP8 | direct video | 3 | 26.9 / 29.6 | 0 | 268 / 412 | −22 / +12 | 6.2 | 95% | 3, 50 |

The phone is lighter at 10 people than at 6: same hop and rung for the speaker, but 4 tiles play
at 10 (66 frames per second over all tiles) against 6 at 6 (88–100). In the VP8 call of 10 the
phone was on direct video at the end of the window and had the highest load of the four.

Delay on the phone is 100–200 ms more than on the Mac's own children (p95 96–101 ms above).
The clock is corrected, and the phone's wifi round trip was 9–12 ms, so the difference is the
phone: decode and display on a busy main thread, and a larger audio jitter buffer.

**Grid, tile limit and 15 fps.** No pin: everyone's tile is small. Other people's cameras on,
as listed.

| run | people, carrier | cameras on | tiles playing | speaker tile fps quiet / phase | freezes, longest | delay p95 ms | call CPU | busy | thermal |
|---|---|---|---|---|---|---|---|---|---|
| grid | 6, VP9 | 4 | 6 | 14.7 / 15.0 | 0 | 266 | 6.5 | 93% | 2 |
| grid | 6, VP8 | 4 | 6 | 14.8 / 22.4 | 0 | 316 | 5.6 | 90% | 2→3 |
| grid | 10, VP9 | 8 | 5 | 28.0 / 29.4 | 0 | 612 | 5.9 | 94% | 2 |
| grid | 10, VP8 | 8 | 5 | 28.9 / 10.8 | 5, 18.4 s | 794 | 6.7 | 96% | 3 |
| 4 tiles | 10, VP9 | 8 | 5 | 13.0 / 14.2 | 1, 7.3 s | 221 | 5.7 | 89% | 2 |
| 6 tiles | 10, VP9 | 8 | 7 | 10.2 / 14.1 | 5, 14.0 s | 732 | 7.9 | 94% | 1→2 |
| 8 tiles | 10, VP9 | 8 | 10 | 25.5 / 20.2 | 6, 2.3 s | 1414 | 7.4 | 98% | 1→2 |
| pinned, senders at 15 fps | 6, VP9 | 0 | 6 | 14.8 / 14.9 | 0 | – | 4.3 | 76% | 1→2 |
| 4 tiles, senders at 15 fps | 10, VP9 | 8 | 4 | 8.4 / 12.0 | 4, 26.2 s | 761 | 7.1 | 97% | 2 |

- The speaker's tile at 15 fps in the 6 person grid is the small layer the speaker sends for a
  small tile, not a phone problem. The other tiles played 25–30 fps each.
- With other cameras on, the phone runs at 89–98% busy whatever the tile limit, and it freezes.
  The 4 tile limit does not bring the load down enough: decoding several direct video streams
  plus the page is more than the phone has. "Tiles playing" counts every playing video
  element, the phone's own camera included.
- Senders at 15 fps saved little: 76% busy against 84% for the same pinned call at 30 fps, and
  the 4 tile call at 15 fps was no better than at 30.

**Phone as speaker.** The phone encodes in software. In both calls the speaker's encode-cost
gate and the frames carrier gave up: the carrier stalled and fell back to RTP over and over
("rtp" in the choice), and what the viewers got was poor.

| carrier | call CPU | busy | what viewers got | delay p95 on viewers ms | thermal |
|---|---|---|---|---|---|
| VP9 | 5.8 | 89% | 5.2–5.4 fps, 89 freezes, frames stalled and restarted 16 times | 1105–1251 | 2 |
| VP8 | 5.6 | 85% | 6.3–6.4 fps, 110 freezes, frames stalled and restarted 32 times | 986–1036 | 1 |

### Galaxy A06 (SM-A065F), the middle phone

Helio G85 (MediaTek MT6769: 6 × 1.8 GHz + 2 × 2.0 GHz), 3.6 GB RAM, Android 16, Chrome 137.
VP8 and VP9 encode in software only. H.264, VP8 and VP9 decode in hardware (see the probe). Same
set of runs as the A23. The Mac ran on battery from 86% to 13% for the first 13 calls; the last
two grid calls (VP8) ran on AC an hour later, on a cool phone.

**Against the bars, the A06 does better than the A23 as a pinned viewer, but not in the grid or as
speaker:**

| bar | phone as pinned viewer, 6–10 people | phone in the grid or with 4–8 tiles | phone as speaker |
|---|---|---|---|
| lip sync ±30 ms | probe −17 to −28: met; carrier +2 to +3 at 6, +56 and −23 at 10 | mostly not measurable | – |
| delay p95 ≤ 120 ms | 198–246 | 197–1463 | viewers 569–881 |
| 0 freezes | 0 | 2–14 per run, up to 37 s long | 65–70 per run on the viewers |
| ≥ 25 fps | 30 | 4–27 | viewers 7–8 |
| no device runs hot | thermal 0–2, SoC 64–70 °C, skin 42–47 °C; no frequency cap | thermal 2, skin 46 °C | thermal 2 |

**Pinned viewer.**

| people | carrier | hop | tiles playing | shown fps quiet / phase | freezes | delay p50 / p95 ms | lip sync probe / carrier ms | call CPU (cores) | phone busy | thermal, SoC / skin °C |
|---|---|---|---|---|---|---|---|---|---|---|
| 6 | VP9 | frames child | 6 | 30.2 / 29.9 | 0 | 177 / 225 | −19 / +2 | 4.0 | 69% | 0, 65 / 42 |
| 6 | VP8 | frames child | 6 | 29.9 / 29.9 | 0 | 150 / 198 | −21 / +3 | 4.1 | 71% | 0→1, 68 / 44 |
| 10 | VP9 | frames child | 4 | 29.9 / 29.9 | 0 | 175 / 241 | −17 / +56 | 4.6 | 78% | 1→2, 70 / 46 |
| 10 | VP8 | frames child | 3 | 29.7 / 29.9 | 0 | 161 / 246 | −28 / −23 | 4.2 | 84% | 2, 64 / 47 |

In the first calls the A06 was also sending its own camera (see "Camera after Disable video"
below), so these numbers include an encode that should not be there.

**Grid, tile limit and 15 fps.**

| run | people, carrier | cameras on | tiles playing | speaker tile fps quiet / phase | freezes, longest | delay p95 ms | call CPU | busy | thermal |
|---|---|---|---|---|---|---|---|---|---|
| grid | 6, VP9 | 4 | 6 | 13.8 / 24.6 | 3, 3.0 s | 1463 | 5.6 | 90% | 2 |
| grid | 6, VP8 (cool phone, AC) | 4 | 6 | 3.8 / 11.9 | 2, 16.0 s | 197 | 3.5 | 63% | 0 |
| grid | 10, VP9 | 8 | 5 | 3.7 / 12.9 | 14, 34.0 s | 1434 | 5.6 | 93% | 2 |
| grid | 10, VP8 (cool phone, AC) | 8 | 4 | 29.7 / 26.6 | 3, 9.9 s | 496 | 5.3 | 86% | 0→1 |
| 4 tiles | 10, VP9 | 8 | 5 | 2.5 / 7.0 | 8, 36.6 s | 880 | 5.2 | 95% | 2 |
| 6 tiles | 10, VP9 | 8 | 6 | 18.2 / 14.6 | 7, 5.7 s | 1223 | 5.7 | 95% | 2 |
| 8 tiles | 10, VP9 | 8 | 10 | 21.9 / 17.5 | 5, 4.3 s | 858 | 5.7 | 96% | 2 |
| pinned, senders at 15 fps | 6, VP9 | 0 | 6 | 15.1 / 14.9 | 0 | – | 3.7 | 63% | 1→2 |
| 4 tiles, senders at 15 fps | 10, VP9 | 8 | 5 | 4.0 / 13.7 | 3, 9.0 s | 538 | 5.5 | 90% | 2 |

As on the A23: with other cameras on, the phone sits at 86–96% busy and freezes, whatever the
tile limit. 15 fps senders bring a pinned call from ~70% to 63% busy; they do not save the
4 tile call.

**Phone as speaker.**

| carrier | call CPU | busy | what viewers got | delay p95 on viewers ms | thermal |
|---|---|---|---|---|---|
| VP9 | 5.6 | 88% | 8.0–8.1 fps, 65 freezes, the carrier stalled and fell back to RTP | 881 | 2 |
| VP8 | 5.6 | 87% | 6.5–6.9 fps, 70 freezes, the carrier stalled and fell back to RTP | 569 | 2 |

**Camera after Disable video.** In 4 of the 13 calls with the A06 as viewer, the phone kept
sending video after the harness pressed "Disable video" (112–643 kbps out against ~22 kbps of
audio in the others). In one of them (10 people, VP9) the page was checked while the button
showed the camera as off: every connection's video sender still held the live, enabled front
camera track, one connection sent it at 320 × 180 and 10 fps, and Android listed Chrome as the
camera's active client. Three short 4 person calls afterwards did not show it, and the A23
never did. The harness presses the button right after joining, while the camera may still be
starting, so a race is the likely cause.

### Redmi A5, the worst case

Unisoc, 3 GB RAM. Not here yet: this is the phone the defaults must pass on, and its run is
still to come.

## H.264 probe (not a product decision)

The frames carrier has no H.264 path. This probe asks whether one would help phones that encode
VP8 and VP9 in software. It is a standalone page (`packages/apps/e2e/probes/webcodecs-probe.html`),
not product code, opened in the phone's Chrome over USB by
`packages/apps/e2e/meet-webcodecs-phone-probe.spec.ts`.

- **Encode, the speaker case:** a camera-like canvas (a moving face shape, moving blocks,
  scrolling text, a grain layer) at 960 × 540 30 fps (1.2 Mbps) and 320 × 180 15 fps (150 kbps)
  encoded at the same time, as main and the small rung, for 2 minutes per codec, in real-time
  mode. A frame is dropped when the encoder still holds more than 2.
- **Decode, the viewer case:** 4, 6 and 8 decoders of the same 640 × 360 30 fps clip at once,
  each drawn to its own canvas at the next animation frame, 40 s each.
- **Quality:** the main rung is decoded on the phone and compared with its source frame (PSNR on
  luma, a frame each second). One decoded frame per codec is saved for an eye check.
- 45 s pause between steps; CPU and heat as in the call runs.

**Support** (`isConfigSupported` at 960 × 540; "hw" = supported with prefer-hardware, "sw" =
supported with prefer-software). H.264 Baseline, Main and High answer the same.

| phone | H.264 encode | H.264 decode | VP8 encode | VP8 decode | VP9 encode | VP9 decode |
|---|---|---|---|---|---|---|
| A23 (Snapdragon 695, Chrome 126) | hw only | hw only | sw only | sw only | sw only | hw and sw |
| A06 (Helio G85, Chrome 137) | hw only | hw only | sw only | hw and sw | sw only | hw and sw |

Neither phone has a software H.264 encoder, and on both `mediaCapabilities` says WebRTC itself
cannot encode H.264 there (`encodingInfo` with `type: "webrtc"`: not supported). So H.264 would
be a frames-only codec on these phones; the RTP fallback could not use it.

**Encode, the speaker case** (2 minutes per codec; encode time is from `encode()` to the chunk,
so it includes the encoder's pipeline delay, not only its CPU time).

| phone | codec | main fps / kbps (target 1200) / p50 / p90 ms | small fps / kbps (target 150) / p50 / p90 ms | PSNR dB | busy | thermal, SoC °C peak |
|---|---|---|---|---|---|---|
| A23 | H.264 hw | 30 / 1648 / 57 / 106 | 15 / 150 / 48 / 97 | 41.1 | 36% | 1, 41 |
| A23 | VP8 sw | 30 / 1207 / 68 / 107 | 15 / 151 / 24 / 79 | 41.3 | 35% | 1, 41 |
| A23 | VP9 sw | 29.9 / 1633 / 92 / 135 | 15 / 154 / 28 / 83 | 36.2 | 40% | 1, 44 |
| A06 | H.264 hw | 30 / 1660 / 60 / 77 | 15 / 154 / 58 / 75 | 40.6 | 36% | 0, 41 |
| A06 | VP8 sw | 30 / 1207 / 47 / 64 | 15 / 151 / 35 / 43 | 36.0 | 40% | 0, 44 |
| A06 | VP9 sw | 30 / 1370 / 56 / 82 | 15 / 154 / 42 / 60 | 36.2 | 48% | 0, 62 |

- On its own, the two-rung encode fits on both phones in every codec: full frame rate, 35–48%
  busy. Hardware H.264 is not cheaper than software VP8 in CPU (36% against 35–40%); it saves
  heat on the A06 against VP9 (SoC 41 °C against 62 °C).
- The hardware H.264 encoder overshoots its target: 1650–1660 kbps for a 1200 kbps target on
  both phones. VP9 overshoots on the A23 too (1633). VP8 hits the target.
- On the A23 the H.264 encoder ignored most key frame requests (4 key frames in 2 minutes for 42
  asked); on the A06 it honoured them.
- Every codec takes 47–92 ms per frame (p50) from `encode()` to the chunk, more than one frame
  interval (33 ms). The encode-cost gate in the product steps down when p90 is over 40% of the
  frame interval, so it would step down on these phones in any of these codecs.
- **Quality:** at the same target the decoded frames look the same by eye. VP9's lower PSNR
  (36 dB against 41) comes mostly from smoothing away the grain layer of the test picture,
  partly at a higher real bitrate than asked for. H.264 hardware is not worse than VP9 here.

So the speaker problem in the calls above is not the encoder alone: a phone that encodes both
rungs at 35–48% busy on its own sat at 85–90% busy as speaker in a call (WebRTC, audio, the
page, the other tiles), and the frames carrier gave up. An H.264 path would not change that on
these two phones, since the encode alone costs about the same.

**Decode, the viewer case** (640 × 360 30 fps per stream, drawn to canvas; "page fps" is the
animation frame rate of the page, so it shows when the main thread is the limit).

| phone | codec, decoder | 4 streams: drawn fps min / page fps / busy | 6 streams | 8 streams |
|---|---|---|---|---|
| A23 | H.264 hw | 29.4 / 56 / 44% | 19.2 / 36 / 48% | 15.4 / 34 / 51% |
| A23 | VP8 sw | 29.7 / 60 / 26% | 29.3 / 60 / 27% | 29.0 / 60 / 29% |
| A23 | VP9 hw (no preference) | 1 of 4 streams fails | 3 of 6 fail | 5 of 8 fail, nothing drawn |
| A23 | VP9 sw | 29.4 / 60 / 25% | 28.5 / 60 / 27% | 28.6 / 60 / 30% |
| A06 | H.264 hw | 25.3 / 30 / 48% | 15.2 / 15 / 52% | 10.2 / 14 / 50% |
| A06 | VP8 hw (no preference) | 25.2 / 27 / 49% | 14.9 / 15 / 54% | 10.5 / 14 / 51% |
| A06 | VP9 hw (no preference) | 25.6 / 29 / 49% | 15.2 / 15 / 53% | 10.7 / 15 / 51% |
| A06 | VP9 sw | 29.6 / 60 / 40% | 29.6 / 60 / 44% | 29.4 / 60 / 48% |

- **Software decode wins on both phones for several tiles.** Frames from a hardware decoder are
  costly to draw: the page drops to 14–36 fps at 6–8 streams while the CPU is half idle. Software
  VP8 or VP9 decode draws 8 streams at 28–30 fps at 25–48% busy.
- **VP9 hardware decode on the A23 breaks with more than about 3 decoders:** the extra
  decoders fail with "Decoding error". The frames carrier does not set
  `hardwareAcceleration` today, so it gets `no-preference`, which picks the hardware decoder
  on both phones.
- H.264 hardware decode behaves like the other hardware decoders: fine for 1–4 tiles, not for
  6–8.
- The A06 did not throttle in any probe step (thermal 0, big cores at 2.0 GHz). The A23 sat at
  thermal 1 after the call runs and kept its big cores at 1.65 GHz.
- One A06 run was lost: at 19:28 the phone went to the home screen during the VP8 6-stream step,
  and Android killed Chrome in the background. VP8 and VP9 decode were run again; the probe now
  marks a step as not valid when Chrome is not in front.

## Open

- iPhone rows, and the 7–8 person call with real people.
- Android: the Redmi A5 (Unisoc, 3 GB), the worst case; on every phone, a screen share seen on
  the phone, the phone as a relay child on a throttled link, and 12 people.
- Safari as frames child: rerun with the shown-count shim for fps and freezes.
- Safari delay: needs a barcode on the Safari camera.

## Slowed child after #2727

The slow watch got a "sluggish" rule: over a 4 s window under 0.65 of the frame rate shown and
under 3 in 4 of the sender's frames (from their seq steps), for 2 s more. Then the child asks for
the small rung, and goes on to direct video if that does not help.

3 person live spec (`meet-video-frames.spec.ts`, 250 kbps on the child, load 4–8, five runs):
the child asks for the small rung after 4.8–6.6 s, shows 28–29 fps there with 0 freezes, stays
for the 30 s hold, and is back on main at ~29 fps.

10 people, one Mac, `WGW_MEET_MEASURE_PHASES=slow` (load 5–23 from the call's own browsers):

| carrier | sender fps / shown share before | stepped to small after | then |
|---|---|---|---|
| VP8 | 29 / 0.62 (old 2 s window: no step) | – | stayed on main at 17.2 fps |
| VP8 | – | 7.2 s | stall ~1.3 s, direct video at ~22 fps |
| VP8 | – | 7.2 s | stall 1.26 s, direct video at 9.2 s |
| VP8 | – | 8.2 s | stall 1.3 s, direct video at 9.2 s |
| VP9 | – | 8.1 s | stall ~1 s, direct video at ~22 fps |

The first row is why the window is 4 s: at 17–19 fps a 2 s window kept crossing the line and
starting the wait over. One VP9 call broke down for every viewer (100+ stalls at load 20+) and
is left out.

The step down now comes within 10 s, at 20 fps or more after it. But in the 10 person calls the
child does not stay on the small rung: the speaker's small encoder is open and the relay sends the
child only the small rung, yet within a second the child stalls and falls back to direct video.
The 3 person runs do not show this. The cause, #2761, is not the relay's queue: that held 13–15 KB
to the child before the switch. The reopened small encoder started its seqs at 1 on its old link
index, where the relay still kept the keyframe of the previous small run. The child showed that old
keyframe, and every new frame counted as late. With seqs that go on (#2762), the same 10 person
slow phase stays on the small rung through the relay:

| carrier | slowed child fps | longest gap | still relayed | fallbacks |
|---|---|---|---|---|
| VP8 | 23.7 | 200 ms | yes | 0 |
| VP9 | 23.6 | 200 ms | yes | 0 |

