# Engineering tasks — Meet relay tree for a much-viewed sender

**Not** a copy of the GitHub issue `- [ ]` acceptance checklists. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs. The proposed issue texts below are drafts to file; once filed, the issues are the record.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

`meet-core` below means `packages/apps/src/meet-core/src/`; `rtc-session` means `packages/apps/src/lib/rtc/session/`.

## Order

1. **Task 1, camera relay tree behind an admin switch:**
   - chunks A, B and D in parallel;
   - C after A;
   - E after B, C and D;
   - F alongside E;
   - G last.

   One PR closes Task 1.

2. **Task 2, screen share through the relay tree:** after Task 1 is merged.
3. **Task 3, forward share frames without a re-encode:** after Task 2 is merged. Chromium first.
4. **Task 4, relay tree on by default:** gated on #2466. Starts only once the real-device numbers are posted on #2461 and reviewed.
5. **Later spikes A and B:** only after Task 1 (the re-encode relay tree) has landed. They are measurements with a prototype, not part of the first build. Each starts with its browser check.

## Chunks (Task 1)

| id                     | owner / agent | skill     | key paths                                                                                                                                                                                                                                                                                                                                                                                                                      | verify command                                                                                                                                                                                                         |
| ---------------------- | ------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chunk-a-relay-frames` | builder       | workspace | `rtc-session/meet-relay-frames.ts` (new), `rtc-session/meet-data-channel.ts`, `meet-core/meet-rtc-session.ts`                                                                                                                                                                                                                                                                                                                  | `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/meet-relay-frames.test.ts src/lib/rtc/session/meet-data-channel.test.ts src/meet-core/src/meet-rtc-session.test.ts`                                      |
| `chunk-b-admin-switch` | builder       | api       | `packages/api/app/Services/Settings/SettingKeys.php`, `packages/api/app/Services/Rtc/RtcSettingsService.php`, `packages/api/app/Services/Admin/AdminStateService.php`, `packages/api/app/Services/Meet/MeetSignalingService.php`, `packages/api/openapi/schemas/admin/rtc.json`, `packages/api/openapi/schemas/rtc/rtc-signaling.json`, `packages/apps/src/lib/rtc/signaling/http-client.ts`, `meet-core/meet-video-sender.ts` | `composer done-gate` (in `packages/api`) and `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-video-sender.test.ts`                                                                                    |
| `chunk-c-relay-slot`   | builder       | workspace | `rtc-session/media-send-slots.ts`, `rtc-session/bindings.ts`, `rtc-session/mesh-connectivity.ts`, `rtc-session/mesh-connectivity.test.ts` (new), `meet-core/meet-video-sender.ts`                                                                                                                                                                                                                                              | `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/media-send-slots.test.ts src/lib/rtc/session/bindings.test.ts src/lib/rtc/session/mesh-connectivity.test.ts src/meet-core/src/meet-video-sender.test.ts` |
| `chunk-d-planner`      | builder       | workspace | `meet-core/meet-relay-plan.ts` (new)                                                                                                                                                                                                                                                                                                                                                                                           | `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-relay-plan.test.ts`                                                                                                                                   |
| `chunk-e-runtime`      | builder       | workspace | `meet-core/meet-relay-tree.ts` (new), `meet-core/meet-rtc-session.ts`, `meet-core/meet-send-encoding.ts`                                                                                                                                                                                                                                                                                                                       | `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-relay-tree.test.ts src/meet-core/src/meet-rtc-session.test.ts src/meet-core/src/meet-send-encoding.test.ts`                                           |
| `chunk-f-admin-toggle` | builder       | apps-ui   | `packages/apps/src/admin-core/src/admin-realtime-collaboration-pane.tsx`, `packages/apps/src/admin-core/src/admin-settings-form-utils.ts`, `packages/apps/src/lib/models/admin-types.ts`, `packages/apps/src/lib/api/mock/admin-bootstrap.ts`                                                                                                                                                                                  | `pnpm --dir packages/apps exec vitest run src/admin-core`                                                                                                                                                              |
| `chunk-g-e2e`          | builder       | testing   | `packages/apps/e2e/meet-relay-tree.spec.ts` (new), `packages/apps/e2e/meet-relay-tree-measure.spec.ts` (new), `packages/apps/e2e/live-tier.mjs`                                                                                                                                                                                                                                                                                                                   | `pnpm --dir packages/apps exec playwright test --config playwright.live.config.mjs e2e/meet-relay-tree.spec.ts`                                                                                                                                            |

## Proposed issue texts

The texts below are drafts in the shape of the `epic.yml` and `task.yml` templates. Before filing, re-read those templates and `developer/issue-filing.md` from `origin/main`. After filing, rename this folder to `<epic>-meet-relay-tree` and set `Source:` with the body-hash.

**Milestone:** the Epic and all its Tasks (including the two later spikes) go into the milestone "Meet: video for 10+" when they are filed.

### Epic: Meet relay tree for a much-viewed sender

**Summary**

- **What:** When many people watch the same person in a call, a few strong computers in the call pass that person's video on to the others, instead of that person sending a separate stream to everyone.
- **Who notices:** The person everyone watches (less upload, less strain on their laptop or phone), and everyone watching (a sharper picture in calls of 6 or more).
- **If we wait:** In calls of 10 or more, the person everyone watches needs about 7–11 Mbps of upload, which most home connections do not have, and their picture drops or freezes for everyone.

**Parent goal:** WeGotWorkspace/Product#77. Related: Epic #2461 (Meet video follows what each person can see).

**Scope**

- Peer-to-peer relay tree for Meet video in `packages/apps`:
  - a relay slot on the media link;
  - relay frames on the Meet data channel;
  - a planner on the sender;
  - forwarding on relays, and fallback on children.
- One admin RTC switch in `packages/api`, served in the Meet join result.
- Rules from the spike (branch `spike/meet-cascade`, design in `.agents/specs/000-meet-relay-tree/`):
  - kick in above 4 people showing the sender;
  - 2 relays;
  - at most 6 children per relay;
  - 1.5 Mbps uplift to relays within the admin video cap;
  - one level, audio direct;
  - desktops only, no TURN pairs;
  - fallback to direct after a 1 s stall.

**Slices**

- [ ] Camera relay tree behind an admin switch (off by default)
- [ ] Screen share through the relay tree
- [ ] Forward screen share frames without a re-encode (Chromium first)
- [ ] Relay tree on by default (gated on #2466)
- [ ] Later spike A: camera through relays without a re-encode, using three quality lanes
- [ ] Later spike B: screen share over the data channel with WebCodecs

**Out of scope**

- A media server (SFU).
- Relay trees with more than one level.
- Relaying audio.
- Phones as relays.

**Done when**

- [ ] All slices are closed.
- [ ] The default is decided from the real-device numbers in #2466.

### Task 1: Camera relay tree behind an admin switch

**Summary**

- **What:** In a call where more than four people watch someone's camera, two strong desktops in the call pass that video on to the others. An admin switch turns this on; it is off by default.
- **Who notices:** Admins who turn it on, and in their calls the person everyone watches (less upload) and the viewers (sharper picture).
- **If we wait:** Large calls keep overloading the uplink of the person everyone watches.

**Parent Epic or Goal:** the Epic above.

**Acceptance criteria**

- [ ] An admin RTC setting "Relay tree for large calls" exists, is off by default, and is served to clients when they join a call. OpenAPI is updated.
- [ ] With the switch off, or with an older client on either side of a link, nothing changes on that link: no extra video slot, no relay messages.
- [ ] With the switch on and more than 4 people showing a sender's camera:
  - the sender picks up to 2 relays;
  - relays are desktops with at least 8 cores, on a direct (non-TURN) path, that show the sender themselves;
  - each relay gets at most 6 children;
  - the rest stays direct.
- [ ] The sender uses 1 relay when its measured upload budget does not fit 2, and none when it does not fit 1.
- [ ] Relays get one stream at the top quality the admin cap allows, at 1.5 Mbps. Each relay re-encodes it per child at the size that child shows.
- [ ] A child's direct video is paused only after relayed frames arrive, and resumes at once when the child falls back.
- [ ] A child falls back to direct video after 1 s without relayed frames, or when the relay's link drops, and stays direct for 30 s.
- [ ] A relay stops forwarding to a child the moment that child falls back.
- [ ] A relay reports its health every 2 s. The sender drops a relay that is CPU-limited, or that forwards to more children than it was given, for more than 5 s.
- [ ] A person relays for one sender at a time; a second sender's plan is refused, and that sender picks someone else.
- [ ] Audio is never relayed.
- [ ] A screen share stays direct. The tree for that sender ends while the share is live.
- [ ] Unit tests for the frames, the planner rules and the role changes.
- [ ] A 6-browser e2e covers: relays planned, children on relayed video, closing a relay brings its children back within 3 s, and switch off means no relay slot.
- [ ] A measurement run at 6 and 10 people (switch off vs on) is posted on the PR.

**Non-goals**

- Screen share through the tree.
- Forwarding without a re-encode.
- Turning it on by default.

**Area:** meet

### Task 2: Screen share through the relay tree

**Summary**

- **What:** A screen share with many viewers goes through the same relays as camera video.
- **Who notices:** Presenters in calls of 10 or more: their computer no longer struggles while sharing.
- **If we wait:** Sharing to 10 people can overload the presenter's computer: one of four test runs broke down. At 15 people it broke down every time.

**Parent Epic or Goal:** the Epic above.

**Acceptance criteria**

- [ ] With the switch on, a screen share with more than 4 viewers uses the relay tree, with the same relay rules as camera.
- [ ] The share's own target flows through each relay unchanged: size, frame rate, detail hint, keep-resolution and per-link bitrate. Each child gets the same share bitrate the presenter would give it directly.
- [ ] Children's text stays as legible as direct, measured with the OCR check from #2462.
- [ ] Children wait longer for a stalled share before falling back, because a share sends few frames.
- [ ] A measurement run at 10 people (direct vs relayed) is posted on the PR: legibility, delay, gaps, presenter and relay CPU.

**Non-goals**

- Forwarding without a re-encode (Task 3).

**Area:** meet

### Task 3: Forward screen share frames without a re-encode

**Summary**

- **What:** Relays pass on the presenter's encoded share frames as they are, instead of decoding and encoding them again.
- **Who notices:** Viewers of a relayed share (it arrives about 130 ms sooner and stays sharp), and relays (much less CPU).
- **If we wait:** A relayed share stays about 150–200 ms behind the presenter's voice, and relays spend most of their CPU re-encoding.

**Parent Epic or Goal:** the Epic above.

**Acceptance criteria**

- [ ] In browsers that support encoded transforms, relays forward share frames without a re-encode. Other browsers keep the Task 2 path.
- [ ] A new child, or a child that lost frames, gets a fresh keyframe from the presenter through its relay.
- [ ] Delay and relay CPU at 10 people are measured against Task 2 and posted on the PR.

**Non-goals**

- Camera video, which needs per-child sizing that forwarding cannot do.

**Area:** meet

### Task 4: Relay tree on by default

**Summary**

- **What:** Turn the relay tree on by default, with the limits adjusted to what real phones and laptops showed.
- **Who notices:** Everyone in calls of 6 or more, without an admin having to find the switch.
- **If we wait:** Only instances whose admin turns it on get the benefit.

**Parent Epic or Goal:** the Epic above.

**Acceptance criteria**

- [ ] #2466 is closed, and its numbers for real phones, real Safari and a real call of 7–8 people are posted on #2461.
- [ ] The relay rules (people before the tree starts, number of relays, children per relay, quality sent to relays, timers) are reviewed against those numbers and changed where needed.
- [ ] The admin switch defaults to on. Admins can still turn it off.

**Non-goals**

- New relay behaviour.

**Area:** meet

### Later spike A: camera through relays without a re-encode, using three quality lanes

**Summary**

- **What:** Find out whether relays can pass on the camera picture without decoding and encoding it again, by having the speaker send each relay three ready-made sizes.
- **Who notices:** Nobody yet: this is a measurement. If it works, relays use much less CPU and children get the picture sooner and sharper.
- **If we wait:** Relays keep re-encoding for every child, which costs about half a core each at 10 people.

**Parent Epic or Goal:** the Epic above. Starts only after Task 1 has landed.

**Background**

- Browser-to-browser simulcast does not work: a receiving connection cannot unpack several simulcast layers.
- So the speaker sends three separate video slots to each relay (large, mid, small). Each carries a clone of the camera track with its own `scaleResolutionDownBy`.
- The relay forwards encoded frames to each child with `RTCRtpScriptTransform`, choosing the lane from that child's view hint.
- A keyframe is per lane: the child or the relay asks over the data channel, and the speaker calls `generateKeyFrame()` on that lane only.

**Acceptance criteria**

- [ ] **Browser check first, verified, not assumed** (the support versions in the source notes are unverified). In Chrome, Safari on macOS, Safari on iOS and Firefox, record:
  - `RTCRtpScriptTransform`;
  - `generateKeyFrame()`;
  - whether frames received on one connection can be sent on another connection.

  The last one was not tested in the earlier micro-benchmark; it decides whether Firefox and Safari can relay at all.

- [ ] A prototype on a spike branch, behind a local flag, with the three lanes, per-child lane choice and per-lane keyframe requests.
- [ ] Measured at 10 people against the re-encode relay tree:
  - speaker upload and CPU;
  - relay CPU and upload;
  - child picture size and quality;
  - delay;
  - the freeze when a child switches lanes or joins.
- [ ] A short report with a recommendation: replace the re-encode path, add it for some browsers only, or drop it.

**Non-goals**

- Shipping it.
- Screen share (spike B and Task 3).

**Area:** meet

### Later spike B: screen share over the data channel with WebCodecs

**Summary**

- **What:** Find out whether a screen share can be sent as encoded frames over data channels, encoded by the presenter's browser with WebCodecs, instead of as a normal video stream.
- **Who notices:** Nobody yet: this is a measurement. If it works, relays can pass share frames on without touching them, and the share's quality can be controlled precisely.
- **If we wait:** A relayed share keeps its extra delay and relay CPU from re-encoding, unless Task 3 solves that first.

**Parent Epic or Goal:** the Epic above. Starts only after Task 1 has landed. Its result is compared with Task 3; together they decide how share frames travel through relays.

**Background**

- **Encoding:** the presenter encodes with `VideoEncoder`.
- **Two data channels per link:**
  - `screen-keyframes`, reliable and ordered, for keyframes and control;
  - `screen-deltas`, unordered with no retransmits, for the frames in between.

  A lost piece of a keyframe would ruin the whole frame, hence the split.

- **Own congestion handling:** check `bufferedAmount` before sending, and skip deltas or lower the encoder bitrate when it grows.
- **Keyframe on demand** when a viewer joins or recovers (`encode(frame, { keyFrame: true })`).
- **Frame capture:** `MediaStreamTrackProcessor` where it exists. Elsewhere (reportedly Firefox), a hidden `<video>` with `requestVideoFrameCallback` and `new VideoFrame(video)`.

**Acceptance criteria**

- [ ] **Browser check first, verified, not assumed.** In Chrome, Safari on macOS, Safari on iOS and Firefox, record:
  - `MediaStreamTrackProcessor` for video, on the main thread and in a worker;
  - `VideoEncoder` and `VideoDecoder` for the codecs Meet uses;
  - the hidden-video capture fallback where the processor is missing.
- [ ] A prototype on a spike branch, behind a local flag: presenter encode, the two channels, congestion handling, keyframe on demand, and decode and render on the viewer. Relays pass the frames on unchanged.
- [ ] Measured at 10 people against the relayed share from Task 2:
  - legibility with the OCR check from #2462;
  - delay;
  - gaps;
  - presenter and relay CPU;
  - recovery after loss.
- [ ] A short report with a recommendation, compared with the result of Task 3.

**Non-goals**

- Camera video.
- Shipping it.

**Area:** meet

## Notes

- Chunk `id` values match `plan.md` chunk ids.
- Test commit before the code commit in each chunk.
- The relay tree e2e is a live-tier spec (`liveTierSpecs`, `playwright.live.config.mjs`). It runs in the nightly live e2e job, not in `apps-e2e` or with `run-full-ci`; the Task 1 PR author runs it locally and posts the result.
- On scope change: update the **issue first**, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.
