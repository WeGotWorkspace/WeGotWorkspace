# Recommendation: Collab mesh scaling

Based on [RESULTS.md](RESULTS.md). The pricing question is how many PHP requests one active person causes in a Docs room, and how much each part of the design takes away.

## Short answer

1. **Fix first, before any part of the design:** saves get stuck on 412 when two or more people type at the same time. It is a bug in today's app, independent of the design (RESULTS, "Bug found").
2. **Build C (one saver per room), with a slow cadence.** It is the only part that lowers the per-person number noticeably, it also helps today's full mesh, and it removes the 412 collisions by design. With today's 2–3 s cadence, C saves requests only while several people type.
3. **Build A (relayed signaling) second, and smaller than designed.** Steady-state signaling is already zero thanks to the push doorbell, so A only cuts the join burst. It cuts that by about 2× at 5 peers, 2.6× at 10 and 4.3× at 20, and it turns quadratic room filling into linear filling. That matters for the 20+ goal and for the 5-worker pool during a burst, but little for the monthly per-person average.
4. **Do not build B (partial mesh with gossip) now.** It works in simulation, but the full mesh is not what costs PHP time.
5. **Look outside the design** at the two biggest per-person items: push reads (fixed, about 900 an hour per active browser) and the JMAP follow-ups every other browser sends after each save (about 0.5 × (N − 1) per save). Removing the follow-up for a document the browser already holds live is worth as much as C.

## Expected PHP requests per active person

Model: `harness/estimate.mjs`. Every input is measured (questions 1–3) except these assumptions:

- push: 15 reads a minute on average (3 s active, 6 s idle, from `docs/realtime-capacity.md`);
- each person opens the document once an hour;
- somebody types during 30 minutes of the hour: 1 person at a time in a 5-person room, 3 at a time in a 20-person room.

| Room | Design | Per person per hour | push | app/doc open | docs signaling | saves | JMAP follow-ups | Change against today | Change without push |
|---|---|---|---|---|---|---|---|---|---|
| 5 | Today | 1300 | 900 | 49 | 39 | 101 | 211 | 0% | 0% |
| 5 | C: one saver | 1315 | 900 | 49 | 39 | 106 | 221 | 1% | 4% |
| 5 | C: one saver, slow cadence (5 s / 10 s) | 1087 | 900 | 49 | 39 | 32 | 67 | -16% | -53% |
| 5 | A: relayed signaling | 1282 | 900 | 49 | 21 | 101 | 211 | -1% | -4% |
| 5 | A + C slow | 1069 | 900 | 49 | 21 | 32 | 67 | -18% | -58% |
| 5 | Not in the design: no JMAP follow-up for a document held live | 1089 | 900 | 49 | 39 | 101 | 0 | -16% | -53% |
| 5 | A + C slow + no follow-up | 1002 | 900 | 49 | 21 | 32 | 0 | -23% | -75% |
| 20 | Today | 1582 | 900 | 99 | 245 | 54 | 284 | 0% | 0% |
| 20 | C: one saver | 1527 | 900 | 99 | 245 | 26 | 256 | -3% | -8% |
| 20 | C: one saver, slow cadence (5 s / 10 s) | 1329 | 900 | 99 | 245 | 8 | 77 | -16% | -37% |
| 20 | A: relayed signaling | 1388 | 900 | 99 | 51 | 54 | 284 | -12% | -28% |
| 20 | A + C slow | 1135 | 900 | 99 | 51 | 8 | 77 | -28% | -65% |
| 20 | Not in the design: no JMAP follow-up for a document held live | 1298 | 900 | 99 | 245 | 54 | 0 | -18% | -42% |
| 20 | A + C slow + no follow-up | 1058 | 900 | 99 | 51 | 8 | 0 | -33% | -77% |

How to read it:

- **Per active person, the design moves the total by about 18–28%** (A + C slow; 18% in a 5-person room, 28% in a 20-person room), because push reads (900 an hour) dominate and the design does not touch them. Without push, the room-dependent part drops by 58–65%.
- The **slow saver cadence** does most of the work. It cuts saves to about a third, and with them the follow-up reads in every other browser.
- **A** removes join signaling, which is a small part of an hour but most of a burst minute.
- **The follow-up reads** are the largest room-dependent item in a 20-person room. They are not part of the design, but removing them is the biggest single lever after push.
- For pricing at about €1–2 per active person per month: if PHP time follows request counts, the design alone lowers compute per person by roughly 18–28%. Adding the follow-up change brings it to about 23–33% (75–77% of the room-dependent part). Push cadence is the next lever. That needs its own spike: for example, a longer push interval while a browser holds live mesh links, because the mesh then already carries document changes.

## Order of work

1. **Bug: stuck 412 after concurrent typing.** Queued as a separate task. Small, independent, and C depends on a save path that recovers from 412 on its own.
2. **C, one saver per room**, in three steps:
   1. Saver election over the mesh among tab leaders with write access: lowest peer id, sticky, with resign on leave. A `saved {etag, state vector}` notice over the data channel. Non-savers keep `PENDING_SERVER_SAVE_KEY` until a notice covers their edits, and save themselves after 12 s without one.
   2. Slow cadence while the room holds other peers (5 s after the last change, at most 10 s). Today's cadence when alone or when the notice path fails.
   3. Measure with this spike's baseline harness: saves and follow-ups per minute with 1 and 3 typists, plus the browser e2e cases (saver tab closes mid-edit, two savers, offline return).
3. **A, relayed signaling for the join**, in three steps:
   1. Generalise the existing peer-link signaling (`lib/rtc/session/peer-link-signal.ts`, today used by Meet over the presence mesh) to one forwarding hop through an introducer in the collab room, with the 2.5 s PHP fallback already in that code.
   2. Browser key: one non-extractable ECDSA P-256 key per browser in IndexedDB. Its thumbprint goes into the collab ticket's reserved `spk` field, and the receiver verifies before `setRemoteDescription`. This shares work with Adaptive Mesh slice 8 (#1097, signed SDP over the mesh for Meet). Build the key and the envelope once, for both.
   3. Change the "stable" rule to "a signaling route to every rostered peer", so existing peers do not fast-poll for a newcomer that is being introduced.
4. **Outside the design, but worth an issue each:** no JMAP follow-up read for a document the browser holds live in a collab room; a cap or backoff on the HTTP fallback poll when one pair cannot link (about 30 polls a minute per affected browser, for the whole session); and a spike on push cadence while mesh links are live.
5. **B only if** a room must grow past what a full mesh of data channels can carry in the browser (CPU, memory, connection count). That is a different limit from PHP, and this spike did not measure it.

## Proposed Epic and Tasks (not filed)

Draft text for the issue tracker, following `.agents/skills/developer/issue-filing.md` and `plain-language.md`. The Epic needs a parent Goal in the Product repository; the product lead picks or files it.

### Epic: Fewer server requests per Docs room (one saver, relayed join)

```markdown
## Summary

**What:** A shared document is saved by one person's browser for the whole room, and new people join through someone already in the room.
**Who notices:** Teams that edit documents together on small hosting; saves stop failing when several people type.
**If we wait:** Each extra person in a document costs more server time, and concurrent typing keeps showing false sync conflicts.

## Technical design

Spike: branch `spike/collab-mesh-scaling` (RESULTS.md, RECOMMENDATION.md). Measured: steady-state signaling is already zero (push doorbell); the per-person cost is push reads, saves and the JMAP follow-up reads that every save causes in the other browsers. One saver with a 5–10 s cadence cuts saves to about a third and removes 412 collisions. A relayed join cuts join signaling about 2× (5 peers) to 4.3× (20 peers) and makes room filling linear.

Order: fix the 412 loop → one saver → relayed join. Partial mesh with gossip is out of scope.
```

### Tasks

1. **Saves recover from 412 after concurrent typing** (bug, prerequisite)
   - Summary — What: saves keep failing for some people after several people typed together. Who notices: anyone co-editing a document. If we wait: their text depends on someone else's save and they see false conflict prompts.
   - [ ] A 412 caused by a collaborator's save always reloads, merges and retries, with a bounded number of attempts per save
   - [ ] No sync-conflict prompt for a race that merging resolves
   - [ ] Unit tests for "second PUT after remerge gets 412"; a live e2e with three typists where every typist's saves return to 200
2. **Elect one saver per collab room**
   - Summary — What: one browser in the room saves the shared document for everyone. Who notices: nobody directly; the server gets fewer save requests. If we wait: every typist keeps saving on their own and saves collide.
   - [ ] Saver = lowest peer id among tab leaders with write access that are linked; sticky; resigns on leave or hide; other peers elect again when it is gone
   - [ ] The saver sends `saved {etag, state vector}` over the data channel after each save; peers store the ETag (`rememberSidecarEtag`)
   - [ ] A non-saver keeps `PENDING_SERVER_SAVE_KEY` until a `saved` notice covers its own edits, and saves them itself after 12 s without one
   - [ ] Browser e2e: the saver's tab closes mid-edit, two savers at once, an offline peer returns; no edit missing on the server
3. **Slow save cadence while the room is shared**
   - Summary — What: while others hold the same document, it is saved every 5–10 seconds instead of every 2–3. Who notices: nobody; the text is in several browsers at once. If we wait: saves and the reads they cause in every other browser stay three times higher.
   - [ ] Saver cadence 5 s after the last change, at most 10 s, while at least one other peer is linked; today's cadence otherwise
   - [ ] Leaving or hiding the page flushes at once
   - [ ] Measure saves and follow-up reads per minute with this spike's baseline harness, before and after
4. **Browser signing key for relayed signals** (shared with #1097)
   - Summary — What: each browser gets its own signing key so peers can check messages passed on by another peer. Who notices: nobody. If we wait: relayed joining and signed Meet signaling cannot be built.
   - [ ] One non-extractable ECDSA P-256 key per browser in IndexedDB, created on first use
   - [ ] Its thumbprint is bound in the collab ticket's `spk` field
   - [ ] Sign and verify helpers for offer, answer and ICE envelopes, verified before `setRemoteDescription`
5. **Join a Docs room through an introducer**
   - Summary — What: a person joining a document connects to one person in it through the server, and to everyone else through that person. Who notices: joining a busy document puts less load on small hosting. If we wait: every join makes everyone in the room poll the server again.
   - [ ] The newcomer does one PHP handshake with an introducer, then sends signed offers to the other peers over the introducer's data channel (one hop)
   - [ ] No relayed answer within 2.5 s: the offer goes again over the PHP mailbox
   - [ ] "Stable" means a signaling route to every rostered peer, so existing peers do not fast-poll for a peer that is being introduced
   - [ ] Measure join time and PHP requests per join at 5, 10 and 20 peers with this spike's relay harness
6. **No JMAP follow-up read for a document held live** (outside the design; may be its own Epic)
   - Summary — What: browsers that already show a document live stop re-reading it from the server after each save. Who notices: nobody; the server gets far fewer reads in busy documents. If we wait: every save in a 20-person room causes about ten extra reads.
   - [ ] A `FileNode` change for a document whose collab room this browser holds live does not trigger `FileNode/changes` + `FileNode/get` for that file (or the saver's `saved` notice covers it)
   - [ ] Measured with the baseline harness at 5 and 20 peers
7. **Cap the HTTP fallback poll for a pair that cannot link**
   - Summary — What: a browser that cannot connect directly to one person in the room stops asking the server every 1–2 seconds. Who notices: nobody; small hosting sees fewer requests. If we wait: one failed connection costs about 30 requests a minute for the whole session.
   - [ ] Back off the HTTP fallback poll when edits do not flow, after N failed dials, while a relayed route exists
