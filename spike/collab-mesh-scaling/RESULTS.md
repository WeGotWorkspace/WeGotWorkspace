# Results: Collab mesh scaling spike

Measurements behind the design "Collab mesh scaling": A relayed signaling, B partial mesh with gossip, C one saver per room. The question behind it is pricing: how many PHP requests one active person causes, and which part of the design lowers that number. The advice is in [RECOMMENDATION.md](RECOMMENDATION.md). How to repeat every run is in [README.md](README.md).

Branch base: `main` at `7ddc7460`. Nothing in `packages/` changed.

## What was measured, and how honest it is

| Question | How | Real or simulated |
| --- | --- | --- |
| 1. Baseline | The real app (production build, `vite preview`) and the real API, on one cloud container. PHP's built-in server ran with 5 workers to match the reference PHP-FPM pool. N headless Chromium browsers, each signed in as its own user (`spike01`…`spike20`), opened one Docs document. A router script logged every API request PHP served: time, PHP milliseconds, status, path, user and JMAP method names (`stack/`). | **Real** app and API. Not a real network: every browser runs on the same machine (loopback, no NAT). |
| 2. One saver (C) | A deterministic event-loop harness (`harness/save-model.mjs`) with real Yjs. Today's save path is rebuilt from the code: debounce of 2 s, longest wait 3 s, backoff to 30 s, one remerge on 412. A mock of the sidecar contract (C7): the `If-Match` header must name the stored ETag, else 412. Mesh links and PUT/GET latencies are simulated. 10 seeds per scenario. | **Simulated** save path and server. The 412 pattern it predicts was checked against the real app in question 1. |
| 3. Relayed signaling (A) | Bare pages in real Chromium WebRTC (`harness/relay/`). Every page talks to the **real** PHP signaling routes (join, poll, send) through the preview proxy. In relay mode a newcomer does one PHP handshake with an introducer. Every other offer and answer then goes over the introducer's data channels, signed with a non-extractable ECDSA P-256 browser key kept in IndexedDB, and verified before `setRemoteDescription`. | Real WebRTC, real PHP routes, real WebCrypto. The poll cadence and the push doorbell are a simplified copy of `poll-cadence.ts`. |
| 4. Gossip (B) | Event-loop harness with real Yjs: 20–30 peers, 3–4 neighbours each, envelopes flooded with de-duplication, frames that overtake each other, 5% loss, one forging peer. | **Simulated** network. |

What could **not** be measured here:

- A real network: NAT, packet loss, mobile links, TURN. Every browser shared one machine and one loopback interface.
- How often a relayed route breaks in real use. Question 3 injects breaks instead.
- A real shared host. The CPU-time numbers come from one cloud container with PHP's built-in server and SQLite, not PHP-FPM with MySQL.
- A person's push cadence. Headless pages get no user input, so the push stream ran at its idle rate (about 2–5 reads a minute per browser). An active person reads push every 3 s (20 a minute, `docs/realtime-capacity.md`). Push is reported but not used for the comparisons, and the per-person estimate uses the documented rate.
- Load: 20 browsers on 4 cores pushed the load average to about 11. Some WebRTC pairs then failed to link (see question 1). It is not possible to tell from here whether those failures also happen on real machines.

## 1. Baseline: PHP requests per Docs room

Phases per run: join (one browser opens the document every 2 s, then 60 s settle), rest (50 s), one person types (60 s, about 5 characters a second), three people type (60 s), rest again (60 s). Counted: every request by the room's users to this document's room, the Team presence room, files, JMAP and push. Requests to other rooms are left out. Raw log: `results/requests-baseline.tsv`; per-run summaries: `results/baseline/summary-N.json`.

### 1a. Joining: requests per joining browser

| Room size | Join window | All requests per browser | Docs room signaling (join, poll, send) | Team presence room | Document reads | Push | PHP seconds for the whole room |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | 65 s | 88 | 8 | 30 | 19 | 22 | 5.7 |
| 5 | 72 s | 73 | 10 | 18 | 21 | 15 | 12.2 |
| 10 | 84 s | 108 | 26 | 33 | 22 | 17 | 42.6 |
| 20 | 119 s | 162 | 40 | 64 | 23 | 24 | 194 |

- The signaling cost of a join grows with the room. Every newcomer makes every peer already in the room poll at the fast cadence until it has linked. Filling a room is therefore quadratic: about 800 docs-room signaling requests to fill a 20-person room, against 16 for a pair.
- The Team presence room costs more than the document room. Opening the app joins presence (`p_groups.team`), and that mesh is what the Docs room reuses for its links. Its join cost also grows with the Team size: 64 requests per browser in a 20-person Team.
- The burst reached about 1,640 requests a minute for the 20-person room, which kept about 1.6 PHP workers busy on average on this machine. That is inside 5 workers, but only because the joins were 2 s apart.

### 1b. Steady state: requests per minute for the whole room

| Room size | Phase | Whole room / min | Docs room polls+sends | Saves (PUT) | Sidecar reads after 412 | JMAP follow-ups | Push (idle rate) | PHP s / min |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | rest | 13 | **0** | 0 | 0 | 0 | 13 | 0.5 |
| 2 | 1 typing | 40 | 0 | 17.5 | 0 | 14 | 9 | 1.7 |
| 2 | 3 typing¹ | 64 | 0 | 30.5 (10× 412) | 8.7 | 16 | 9 | 3.3 |
| 5 | rest | 18 | **0** | 0 | 0 | 0 | 18 | 0.7 |
| 5 | 1 typing | 76 | 0 | 17.6 | 0 | 37 | 22 | 2.8 |
| 5 | 3 typing | 98 | 0 | 29.8 (13× 412) | 9.6 | 39 | 20 | 4.2 |
| 10 | rest | 122 | 85² | 0 | 0 | 0 | 36 | 4.0 |
| 10 | 1 typing | 223 | 84² | 17.6 | 0 | 77 | 41 | 7.9 |
| 10 | 3 typing | 286 | 82² | 56.5 (31× 412) | 26.9 | 80 | 39 | 14.3 |
| 20 | rest | 106 | 32² | 0 | 0 | 0 | 72 | 3.5 |
| 20 | 1 typing | 307 | 30² | 17.4 | 0 | **169** | 87 | 11.7 |
| 20 | 3 typing | 257 | 28² | 17.4 (11× 412)³ | 8.7 | 125 | 71 | 11.9 |

¹ With 2 peers both type. ² Not the room's normal state; see "One unlinked pair" below. ³ Two of the three typists were stuck on 412 from the start; see "Bug found".

**Polls against saves.** Once a room is linked, the push doorbell (#2294, #2287) already keeps its document room from polling at all: 0 polls in rest and while typing, with 2 and with 5 peers. Polls now happen in two places only: while someone joins (table 1a), and when a pair cannot link (below). In the typing phases the PHP load is saves, plus what saves cause in every other browser.

**Saves scale with typists, not with readers.** Only the author saves its own edits: the editor skips Yjs-origin transactions, `docs-collab-editor.tsx`. One typist makes 17.5 saves a minute in a room of 2 or of 20. Several typists collide on the sidecar ETag: 30–55% of their PUTs were refused with 412 (10 of 35, 13 of 34, 31 of 65 and 11 of 20 at 2, 5, 10 and 20 peers), and each refusal costs a sidecar GET and a second PUT.

**JMAP follow-ups grow with the room.** Every save changes the file, so every other open browser's push read sees a `FileNode` state change. It then sends `FileNode/changes` and `FileNode/get`. Measured: 0.8, 2.1, 4.4 and 9.7 follow-up requests per save at 2, 5, 10 and 20 peers. That is about **0.5 × (N − 1) per save**. At 20 peers one typist causes 169 follow-ups a minute: ten times the saves themselves. Every peer already holds this document live over the mesh, so most of these reads fetch nothing the peer lacks.

**One unlinked pair.** In the 10- and 20-peer runs one or three late joiners never linked with one peer. The presence reuse handshake timed out (`reuse-miss: ack-timeout`) and the direct connection reached ICE "connected" but never opened its channel (`results/baseline-debug/rtc-10-spike10.log`). That browser then stays on the HTTP fallback (1 s while edits flow, 2 s otherwise) for the whole session: about 26–30 polls a minute per affected browser, with no further redial. The failure may come from the CPU load (load average 11 on 4 cores). The cost that follows from one failed pair is real behaviour of the current code.

### Bug found: a save gets stuck on 412 after concurrent typing

The request log shows, per user, P = PUT and G = GET, in seconds since three people started typing (typing stopped at 61 s; 5-peer run):

```
spike01 P200@3 P412@6 G200@6 P412@6 G200@7 P412@11 G200@11 P412@19 G200@19 P412@35 G200@35 P412@65 P412@95 P412@125
spike02 P412@3 G200@3 P200@3 P200@6 P200@9 … P200@62
spike03 P412@3 G200@3 P412@4 G200@4 P412@8 G200@8 P412@16 G200@17 P412@32 G200@33 P412@62 P412@92 P412@122
```

Two of three typists never save again. They retry every 30 s with an ETag the server no longer holds. It shows up with 2 typists too, and in the 20-peer run. The likely cause is in `docs-collab-save-attempt.ts`. After a 412 the client reloads the sidecar and merges once (`remergeAttempted`). When the second PUT is refused as well, the flag stays set. Every later attempt then throws on 412 without reloading, so the ETag never refreshes. `reportDocsSyncConflicts` also shows the person a conflict that a merge would resolve. The stuck clients' text reaches the server only because the winning client receives it over the mesh and saves its full state. When the winner leaves, that text stays in IndexedDB until a reload or until a person resolves the conflict.

This is outside the spike's scope (no product change). It is queued as a separate task: "Fix Docs save stuck on 412 after concurrent typing".

## 2. One saver per room (C)

**Setup.** `harness/saver-scenarios.mjs` compares three policies on the same scripted rooms:

- `every-author`: today. Each peer saves its own edits: 2 s debounce, 3 s longest wait, backoff to 30 s, and one remerge on 412 with the flag described in the bug above.
- `single-saver`: the peer with the lowest id among itself and its linked peers saves every change, with today's timers. After each save it sends `saved {etag, state vector}` over the mesh. A non-saver keeps its own edits marked unsaved, and saves them itself if no `saved` notice covered an edit within 12 s. On 412 the saver merges again, up to 3 times. A peer that gains the saver role saves at once what the last `saved` notice did not cover.
- `single-saver-slow`: the same, but while other peers hold the document the saver waits 5 s after the last change and at most 10 s.

Rooms of 2–20 peers, 1 or 3 typists (5 characters a second for 60 s). Mesh latency 10–60 ms, server latency 40–160 ms. 10 seeds per scenario. "Missing" counts edits a surviving peer holds that the server lacks 60–90 s after typing stopped. "Never saved" counts edits that exist nowhere on the server. Raw output: `results/saver-scenarios.json`.

### Save requests per minute (mean of 10 seeds)

| Room | Policy | PUT / min | of which 412 | Sidecar GET / min | Conflict prompts | Missing / never saved |
| --- | --- | --- | --- | --- | --- | --- |
| any size, 1 typist | every-author | 16.8 | 0 | 0 | 0 | 0 / 0 |
| any size, 1 typist | single-saver | 17.4–17.6 | 0 | 0 | 0 | 0 / 0 |
| any size, 1 typist | single-saver-slow | 5.3 | 0 | 0 | 0 | 0 / 0 |
| 5 peers, 3 typists | every-author | 33.1 | 12.8 | 4.4 | 13.9 | 0 / 0 |
| 5 peers, 3 typists | single-saver | 17.6 | 0 | 0 | 0 | 0 / 0 |
| 5 peers, 3 typists | single-saver-slow | 5.3 | 0 | 0 | 0 | 0 / 0 |
| 20 peers, 3 typists | every-author | 31.9 | 12.5 | 3.9 | 14 | 0 / 0 |
| 20 peers, 3 typists | single-saver | 17.6 | 0 | 0 | 0 | 0 / 0 |
| 20 peers, 3 typists | single-saver-slow | 5.3 | 0 | 0 | 0 | 0 / 0 |

The 10-peer rows match the 5- and 20-peer rows. With one typist, a saver changes nothing: today only that typist saves anyway. With several typists, one saver halves the PUTs, removes every 412, sidecar GET and conflict prompt, and makes the save rate independent of how many people type. Only the slower cadence lowers the rate below one typist's. That is safe because every other peer holds the same text in memory and in IndexedDB: a save is a backup, not the only copy. The harness's 412 rate for today (about 39% of PUTs) sits inside the range the real app showed in question 1 (30–55%).

### Failure cases (10 seeds each; mean / worst)

| Scenario | Policy | Missing on server | Never saved | Conflict prompts | Time until survivors' edits are on the server |
| --- | --- | --- | --- | --- | --- |
| Saver crashes while idle, 3 typists | every-author | 143 / 480 | 34 / 114 | 9.5 | not within 100 s in most seeds |
| | single-saver | 0 / 0 | 0 / 0 | 0 | 3.1 s |
| | single-saver-slow | 0 / 0 | 0 / 0 | 0 | 4.1 s |
| Saver crashes with a PUT applied, answer lost | single-saver | 0 / 0 | 0 / 0 | 0 | 3.3 s |
| | single-saver-slow | 0 / 0 | 0 / 0 | 0 | 3.5 s |
| Saver crashes with a PUT lost | single-saver | 0 / 0 | 0 / 0 | 0 | 3.1 s |
| | single-saver-slow | 0 / 0 | 0 / 0 | 0 | 4.1 s |
| Two savers: mesh split 3+3 for 20 s, 4 typists | every-author | 0 / 0 | 0 / 0 | 18 | — |
| | single-saver | 0 / 0 | 0 / 0 | 0 | — (44 PUT/min, 19 of them 412, while split) |
| | single-saver-slow | 0 / 0 | 0 / 0 | 0 | — (14 PUT/min, 5 of them 412) |
| Two savers: one peer loses only its link to the saver | single-saver(-slow) | 0 / 0 | 0 / 0 | 0 | — |
| A peer edits offline 33 s and comes back | all three | 0 / 0 | 0 / 0 | 0 | — |
| The saver itself edits offline and comes back | all three | 0 / 0 | 0 / 0 | 0 | — |
| Offline peer returns to an empty room | all three | 0 / 0 | 0 / 0 | 0 | — |
| Everyone closes within 1 s of the last key | all three | — | 0 | — | — |

- In the "crash" rows `every-author` loses nothing for good: the edits sit in IndexedDB. They stay off the server because the survivors are stuck on 412, which is the bug above. One saver avoids that state.
- Two savers at once are harmless for data. The sidecar precondition is the real guard: the second saver gets 412, merges and saves again. It costs requests while the split lasts, not text.
- The fallback (save your own edits when no `saved` notice covers them in 12 s) fired only in the offline and split cases: 1–4 saves per run. It is the safety net that makes the role election non-critical.

### Reusable code

| Existing code | Reuse for one saver |
| --- | --- |
| `persistCollabSave` (`docs-collab-save-attempt.ts`), `armSaveTimer` (`docs-collab-save-timer.ts`) | The saver's save path as it is. The slow cadence is a different `saveDelayMs` and longest wait. |
| `PENDING_SERVER_SAVE_KEY` (`lib/collab/pending-server-save-key.ts`) and `updatePendingState` | A non-saver keeps this flag set until a `saved` notice covers its own edits. That is the fallback trigger, and sign-out and leave already respect it (`docs-collab-leave-room.ts`, `offline-wipe.ts`). |
| `rememberSidecarEtag` (`lib/collab/docs-collab-etag.ts`) | Peers store the ETag from `saved` notices, so a peer that takes over saves without a 412. |
| `resolveDocsLeaderClaim` and `electStickyDocsLeaderTabId` (`docs-collab-tab-sync.ts`) | The same rules one level up: contenders collapse to the lowest id, and the role is sticky until resign, leave or staleness. The browser's tab leader already holds the mesh, so the room saver is chosen among tab leaders. |
| Data-channel frames (`lib/rtc/session/data-channel-frames.ts`) | Carry `saved` and `saver-resign` next to Yjs updates. |

## 3. Relayed signaling (A)

**Setup.** `harness/relay/run-relay.mjs`. An existing room of N − 1 peers is first fully linked over PHP and left to settle (no polls). Then a newcomer joins.

- **php** (today's shape): the newcomer sends an offer to every peer through the PHP mailbox. Each peer's browser is woken by the push doorbell (emulated: a ring 0–3 s after the roster change or a message). It polls at 400 ms, then 1.2 s while a rostered peer is unlinked, and stops when all are linked.
- **relay** (design A): the newcomer does one PHP handshake with an introducer (the first peer). It then sends every other offer over the introducer's data channel. The introducer forwards it one hop, and the answer comes back the same way. Each relayed offer and answer is signed with the browser key, and the receiver checks the key against the thumbprint the roster carries (standing in for `spk` in the ticket) before `setRemoteDescription`. A peer that sees a rostered peer with a signaling route (a linked neighbour reports it linked) needs no fast poll. Fallbacks: an offer with no relayed answer within 2.5 s goes again over PHP (`PEER_LINK_ANSWER_WAIT_MS`), and an existing peer that saw the newcomer but got no relayed offer within 6 s polls PHP.
- **relay-unsigned**: relay without the signatures, to isolate their cost.

Counted: all PHP signaling requests by all peers in the 20 s after the newcomer joined, and the time until the newcomer had a data channel to every peer. ICE gathering never reports "complete" in this container, so both modes wait 250 ms after the last candidate and send the description with its candidates (one message each way). The harness dials one peer after the other, so the join times include that serial wait. The real client dials in parallel, which makes absolute times shorter. The comparison between the modes still holds.

### Join over PHP against join over a relay (medians)

| Peers (newcomer included) | Mode | Trials | Join time, ms (median, min–max) | PHP signaling requests, all peers (median) | of which poll / send | Newcomer's own PHP requests | Relay saves |
|---|---|---|---|---|---|---|---|
| 5 | php | 4 | 2730 (1683–3362) | 41.5 | 32.5 / 8 | 15.5 | — |
| 5 | relay | 4 | 1596 (1581–2882) | 21 | 18 / 2 | 8 | 2.0× |
| 5 | relay-unsigned | 4 | 2020 (1615–2465) | 23 | 20 / 2 | 10 | 1.8× |
| 10 | php | 4 | 3528 (3205–3614) | 80.5 | 61.5 / 18 | 20 | — |
| 10 | relay | 3 | 3317 (2859–5873) | 31 | 28 / 2 | 8 | 2.6× |
| 10 | relay-unsigned | 1 | 2864 | 30 | 27 / 2 | 8 | 2.7× |
| 20 | php | 3 | 6852 (6111–7073) | 245 | 206 / 38 | 39 | — |
| 20 | relay | 2 | 5869 (5445–6293) | 57.5 | 54.5 / 2 | 9 | 4.3× |
| 20 | relay-unsigned | 3 | 5444 (5407–6749) | 54 | 51 / 2 | 10 | 4.5× |

Sources: `results/relay-5-10.log`, `relay-10.json`, `relay-20.log`, `relay-20b.json` (clean runs: introducer stays, no frame loss). Every trial listed linked the newcomer to every peer. Trials whose *bootstrap* (the existing room linking over PHP before the newcomer arrives) timed out under CPU load are not trials of the relay; they are listed in each file's `failed` and left out. The 5-peer rows come from the run log, which keeps counts but not the per-message signing times.

- Join cost over PHP grows with the room: each existing peer is woken and fast-polls while the newcomer is unlinked, so the burst is roughly (N − 1) × polls. Over the relay the send count is fixed (one offer, one answer via PHP) and each existing peer polls once or twice on the doorbell. The saving is about 2× at 5 peers, 2.6× at 10 and 4.3× at 20, and grows further with the room.
- Join time is the same or shorter over the relay. The introducer's channel delivers in milliseconds, while PHP delivery waits for the doorbell and a poll. Spread within a mode is larger than the gap between relay and relay-unsigned, so the signatures have no measurable effect on join time.
- The remaining polls in relay mode are the doorbell reaction of each existing peer to the roster change. A peer that already has a route to the newcomer could skip even that poll; that was not tried.

### Cost of the signatures

| What | Cost in Chromium (this container) |
| --- | --- |
| Create a non-extractable ECDSA P-256 key and store it in IndexedDB (first visit) | about 6 ms |
| Load it from IndexedDB (every later visit) | about 1 ms |
| Sign one description (600 B – 6 KB) | 0.07 ms |
| Verify one, including thumbprint (SHA-256) and key import | 0.12 ms |
| All signing and verifying for one join | about 3 ms at 5 peers, 8 ms at 10, 17 ms at 20 (sum over all peers) |

The key stays non-extractable after the IndexedDB round trip (`extractable: false` on reload). The signature cost per join is a few milliseconds of browser CPU, which disappears next to the network waits.

### How often the PHP fallback is needed

| Case | Peers | Trials | Joins that needed the PHP fallback | Fallbacks per join | PHP signaling requests (median) | Join time, ms (median, min–max) |
|---|---|---|---|---|---|---|
| Introducer stays, no frame loss (all clean relay and relay-unsigned trials above) | 5–20 | 17 | 1 of 17 | 0 (one join: 1) | as in the table above | as above |
| Introducer leaves right after the PHP handshake | 5 | 4 | 4 of 4 | 3 (every other peer) | 39 (php mode: 41.5) | 3026 (2559–3843) |
| Introducer leaves right after the PHP handshake | 10 | 1 | 1 of 1 | 8 (every other peer) | 82 (php mode: 80.5) | 5198 |
| 20% of relayed frames dropped | 5 | 5 | 3 of 5 | 0, 0, 1, 1, 2 | 37 | 6502 (1586–9685) |
| 20% of relayed frames dropped | 10 | 1 | 1 of 1 | 3 | 63 | 7323 |

Sources: `results/relay-intro-leaves-5.json`, `relay-intro-leaves.json`, `relay-drop20-5.json`, `relay-drop20.json`. The 10-peer fault runs have one good trial each; the others failed in bootstrap under CPU load (listed in `failed`).

- The fallback always completed the join: every trial in every fault case linked the newcomer to every peer.
- When the introducer leaves, every relayed offer falls back, and the join costs what a PHP join costs (39 vs 41.5, 82 vs 80.5). It is never worse than today, only slower by the 2.5 s answer wait. A newcomer that picks a fresh introducer from its linked peers would avoid most of that; not built here.
- With 20% frame loss, each lost offer or answer costs one 2.5 s wait and one PHP round trip. Join time spreads widely, and the PHP cost sits between relay and php mode.
- The one clean-run fallback (20 peers, relay-unsigned) came from an answer that did not arrive within 2.5 s on a machine at load ~11. On an idle machine it would likely not occur; on a busy low-end phone it might.

Not measurable here: how often the introducer's channel or the target's ICE fails on real networks. The relay only carries signaling. ICE between newcomer and target succeeds or fails exactly as it does with PHP signaling, and TURN is needed in the same cases. A relayed route fails only when the introducer leaves, drops frames or is overloaded during the join.

## 4. Partial mesh with gossip (B), short

**Setup.** `harness/gossip-sim.mjs`. Each peer's Yjs `clientID` is the first 32 bits of SHA-256(thumbprint ‖ n), shifted right by one so that Yjs gets a positive integer. Every update travels as an envelope with author, id and key, flooded to all neighbours except the sender and de-duplicated by id. Every frame has its own delay, so frames overtake each other, and several paths deliver the same envelope. Every 5 s each peer exchanges a state vector with one neighbour to repair losses. 30 s of typing, 5 seeds per row.

| Peers | Neighbours | Typists | Frame loss | Delay per frame | Converged after typing stopped (median / worst) | Same accepted set, nothing pending | Frames per update (full mesh: N − 1) | Verifies per peer per second | Forged envelopes |
|---|---|---|---|---|---|---|---|---|---|
| 20 | 3 | 3 | 0% | 10–90 ms | 0 / 50 ms | 5 of 5 | 59 (19) | 14.3 | — |
| 20 | 4 | 3 | 0% | 10–90 ms | 0 / 0 ms | 5 of 5 | 79 (19) | 14.3 | — |
| 30 | 3 | 5 | 0% | 10–210 ms | 250 / 300 ms | 5 of 5 | 89 (29) | 24.2 | — |
| 20 | 3 | 3 | 5% | 10–210 ms | 250 / 250 ms | 5 of 5 | 59 (19) | 14.3 | — |
| 20 | 3 | 3 | 0% | 10–90 ms | 0 / 50 ms | 5 of 5 | 56 (19) | 14.4 | rejected by every peer (about 120 rejections a run) |

"0 ms" means every peer already showed the same text at the first check (every 50 ms) after the last keystroke. Raw output: `results/gossip.json`. Node's WebCrypto measured 0.08 ms per sign and 0.13 ms per verify, the same as Chromium.

- Yjs converges with out-of-order and duplicate delivery. Updates that arrive before their dependencies wait as pending structs and apply when the gap closes. At the end no peer held pending structs, and every peer had accepted the same set of envelopes. Forged envelopes (author's clientID, wrong key) were rejected by every peer.
- The cost is traffic. Flooding sends each update over every edge, about 3 times the frames of today's full mesh, where the author sends one copy per peer. Each browser sends only to its 3–4 neighbours, though, so no browser's fan-out grows with the room.
- Signing every keystroke update costs 0.07 ms per update for the author. Each peer verifies every update in the room once, at 0.12 ms: 15 updates a second (3 people typing) take about 2 ms of CPU a second. Batching updates for 50–100 ms would cut that by 5–10 times. CPU is not the limit; key distribution and clientID binding are the work.

B was not taken further: questions 1–3 show that the PHP load does not come from the full mesh.

## Biggest risks

1. **The JMAP follow-ups, not the signaling, grow with the room.** About 0.5 × (N − 1) reads per save. A fewer-saves design (C slow) helps proportionally. Removing the follow-up itself for a document the browser already holds live would help more, but that is outside this design.
2. **Saves with several typists are broken today** (412 loop, conflict prompt). Any design that keeps every author saving keeps that problem. Fix it first, independent of C.
3. **One unlinkable pair costs about 30 polls a minute for the whole session.** With 20 peers, any pair that cannot link (NAT without TURN, a failed reuse handshake) keeps a browser on the HTTP fallback. Relayed signaling does not change ICE success, so it does not fix this. A cap or backoff on the fallback poll would.
4. **The join burst is quadratic in the room size**, in both the Docs room and the Team presence room. A at least makes the Docs part linear: one PHP handshake per newcomer, plus one doorbell poll per existing peer.
5. **Measured on one machine.** No NAT, no real loss, no real shared host. The relay failure rate and the CPU seconds per request must be confirmed on a host with the k6 script (`tools/load/rtc-shared-hosting.k6.js`) and a real two-network test.
6. **Election edge cases in C** were simulated, not run in browsers: a slow saver whose tab is hidden or throttled, a read-only saver (only peers with write access may be chosen), and many tabs of one browser (choose among tab leaders).
