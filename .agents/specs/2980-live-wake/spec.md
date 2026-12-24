Source: #2980 (body-hash: 7aecc7c6)
Goal: WeGotWorkspace/Product#153 (traffic budget); related WeGotWorkspace/Product#149 (live)

# Lighter, faster live sync: room wakes, calm reconnects, fewer requests per change

The core of this Epic is step 2, room wakes: one suite-wide way for peers to say "check your feed". Steps 1, 3 and 4 are smaller and have their own sections at the end.

**Status:** from the overnight traffic spike of 2026-12-21 (bare harness and app, cells X1–X13; the raw notes and scripts stay outside the repository, on spike branch `claude/traffic-spike-fcf42f`, which is not merged). It extends
#2525 live architecture (`.agents/specs/2525-live-architecture/`) Tier 0 and
#2523 bell cadence (`.agents/specs/2523-bell-cadence-profiles/`) section 8.
It sits next to #2546 variant S (`.agents/specs/2546-forwarded-signaling/`).
These specs were read from `origin/main` at `fa14e666d`.

Evidence labels, as in #2525:
- **R**: read from code on `origin/main`.
- **M**: measured in the spike (cell named).
- **G**: assumed.
- **E**: estimated from a spike cell (cell named), not measured end to end.

## Summary for the product lead

**What exists.**
- Colleagues already wake each other: after a write, the writer's tab sends a content-free `check-now` over the Team presence data channel, and the receiver asks the server at once (R, #1662).
- The bell (doorbell) is the safety net and the only route for changes made outside the browser (R, #2525).

**What is missing.**
1. Wakes only reach people the writer's tab can *name*. Team-wide collections, a sharee's own writes, task comments and Drive are not named today, so they wait for the bell (R, #2523 section 8, "wake gaps").
2. A file-share guest (no Project grant) is in no Team or Project room. They sit only in the collab room of a document they have open (R, `PrincipalRoomAuthorizer`, #2840). With no document open nobody can wake them, so they wait for the bell. A guest who is a Project collaborator (#2841) does hold the Project room (`p_projects.{id}`), like any collaborator.
3. Collaborators have a Project room (R, #2841), but nothing sends wakes into it.

**The change.** A wake goes to a **room**, not to a list of names: the room whose roster is the audience of the write.
- Team collection: the Team room.
- Project item: the Project room.
- An open document or sheet: its collab room.

The server already decides who is on each roster, so the wake carries nothing but "check your feed". Each receiver reads its *own* feed, and the server decides what it gets.

- This closes most of the wake gaps.
- It gives guests and collaborators the same sub-second path as members, wherever they share a room with the writer.
- It lets the bell slow down to its #2523 slow class (15 s, decided 2026-12-21 for this Epic; #2523 section 8 still proposes 10 s and this Epic overrides it) for everyone who is linked.

**What it costs.**
- One early bell read per woken person per write. That person's next regular read is pushed back, so a quiet minute costs the same as today.
- At most one early read per wake gap (2 s), even under a flood of wakes.

## Goal

| | today | after |
|---|---|---|
| Change by a linked colleague, member receiver | 0.2–0.8 s if named, else bell (M: A-base unannounced, median 2.7 s, max 5.9 s) | p50 0.0 s / p95 1.1 s + pull (M X13); a collaborator's Project write when no member has the Project open: next bell read (Decision 5) |
| Same, guest receiver with the document open | bell only | sub-second |
| Same, collaborator receiver | bell only | sub-second |
| Change from outside the UI (DAV, MCP, cron) | bell, max one interval | bell, max one slow interval (15 s, this Epic; #2523 proposes 10 s) |
| Bell reads per linked person per minute | 12 (M: A-base steady) | 4 at 15 s (E from X2); a guest's bare total incl. wakes 20 → 7.7 at a 10 s slow class (M X13); lower at 15 s |

## Layers

### 1. Transport (exists; no new channel)

- **Data channels in rooms the user is already in (R):**
  - Team room (`p_groups.{slug}`, `principal` mesh): members.
  - Project room (`p_projects.{id}`): members with the Project open, and collaborators always.
  - Collab room (`f_…`, `collab` mesh): everyone with the document open, including guests.
  - Meet room: call participants.
  - No new room, no multiplexing of rooms (decided for #2841 on 2026-12-12).
- **Cross-tab (R, M):** one leader per browser holds the bell: the hub in `jmap-push-hub.ts`, using the Web Locks helper in `web-locks-leader.ts`. M: the tabs phase of A-base adds no bell reads. A wake that any tab receives is forwarded to the leader over the existing BroadcastChannel.
- **Server:** the bell (`GET jmap/events`, Tier 1) and its slow class (#2523). Unchanged.
- **#2546 variant S** uses the same data channels to carry signaling. Room wakes ride the same `RtcPeerMesh` and its send queue, so a link that variant S sets up carries wakes at once.

### 2. The wake envelope (one shape)

- `{ v: 1, kind: "check-now" }`. This is exactly today's presence envelope (R, `presence-envelope.ts`: the parser strips every other field, tested).
- **No ids, titles, paths, collections, counts or usernames. Ever.**
  - The only information is "someone in this room wrote something", plus the sender, whom the receiver already knows from the roster.
  - This holds for guests and collaborators by construction: they learn nothing that the room roster has not already shown them.
- Envelope `v: 2` is not planned. Any wish for scoped wakes ("only Tasks changed") must go through a new spec with a per-receiver authorisation argument.

### 3. Who wakes whom (targeting)

- The writer's tab picks the **room** whose roster covers the write's audience. The app declares which one (section "How apps plug in"). It sends the wake to every linked peer in that room except peers of the writer's own username (today's `sendToUsernames` already skips them, and an inbound `check-now` from self is dropped), so own-device wakes stay out until #2523 question 10.
- **Relay for collaborator writes (Decision 5):** a collaborator is not in the Team room, so a member whose tab is in both the Project room and that Project's Team room forwards a collaborator's Project-room wake to the Team room. Every such member relays, once per received wake, never a relayed wake again; receivers merge the copies in one wake gap, so N relays cost one early read. If no member has the Project open, members get the change at their next bell read (accepted exception in #2980).
- **Personal shares** keep today's named wakes: user grants from `shareWith`, sent over the Team room. A personal share is only possible between people who share a Team (decided 2026-11-26).
- **Server-named targets (`X-Wgw-Notified`)**: keep them for members, but filter them (see Security). An external writer gets no header; the room wake replaces it.
- **Own other devices:** not woken by this Epic. #2980 keeps own devices waking each other out of scope until product answers #2523 question 10; until then those edits reach the writer's other devices through the bell.
- **Over-waking is allowed; missing a wake is not fatal.**
  - A receiver outside the audience does one early read that answers "nothing new" (one request, no data).
  - A receiver that misses a wake gets the change at its next bell read.

### 4. Receiving, coalescing and the budget

- A wake makes the bell reconnect now through today's path (R): `subscribeMeshCheckNow` (`packages/apps/src/lib/jmap-client/push/mesh-check-now.ts`) → `MeshCheckNowTransport` → the hub's `wake` → `reconnectNow("check-now")` (`jmap-push-hub.ts`). Today's listener takes no arguments (`subscribeMeshCheckNow(() => void)`, `presence-store.ts` `emitCheckNow`); #2982 extends the port with the inbound room and the sender, so a member in both rooms can tell a collaborator's Project-room wake from a Team-room wake. The bell answers with the state of *this* user; the existing pull then fetches only what this user may see.
- **At most one early read per wake gap** (2 s on `shared`, #2523). The first wake reads at once. Wakes within 500 ms of a read are copies of the same write (relays from several members, or the same wake over two rooms; one hop takes milliseconds) and are dropped, so N relays cost one early read. Later wakes inside the gap are merged into one read at the end of the gap, so a second write never waits for the regular read (decided in #2982, 2026-12-22).
- **Once per browser:** presence hands every inbound envelope to every window, so only the window that dials the mesh admits the wake (or forwards it to the bell leader); the other windows' copies are ignored by the hub (#2982).
- **Wake budget per receiver:** at most 20 early reads a minute (M X13: at 10/min a few wakes were already ignored at ~7 changes a minute; under a flood with 3/min the cost stayed flat and latency fell back to the slow bell, p95 9.5 s, nothing lost). Above the budget, wakes are ignored until the next regular read. This bounds what a hostile or buggy peer can make a browser spend: 4 regular (15 s) + 20 early = 24, still under the 30 a minute per-browser budget.
- An early read pushes the next regular read back by one interval. So a busy room costs about one read per wake gap, and a quiet room costs nothing extra.

### 5. Election and fallback (no leader)

- **No leader election between people.** Each browser keeps its own bell. The knock lab (X6) shows that a leader saves little (54 vs 74 a minute at high churn), and it needs a new shared wake endpoint that leaks who has news when.
- **Peer drop:**
  - The link heartbeat is lost after 3.5 s for every real drop (M: X3 drop lab, all modes).
  - A lost link takes the browser out of the slow class at once (#2523 "a lost link counts at once").
  - The browser is then bounded by the normal interval (3 s).
  - **Blind spot (M, X3 js-pause):** a peer whose JavaScript hangs keeps a `connected` link forever and sends no wakes. Its *own* writes then also stop, because its JS is hung. A change written by *another* peer still wakes everyone else. Worst case: one slow interval (15 s).
- **Split groups (G, X6 `split` not yet run):** each side wakes its own side. The other side gets the change at its next bell read.
- **Stall and reconnect (M, A-base / B-icebatch):** wakes are lost while a link is down. The bell catches up at the normal interval. Nothing is replayed over RTC.
- **Room above 32 peers, or WebRTC blocked:** no link, so no slow class. The bell stays at the normal interval (#2523 section 8: the safe failure).

### 6. Authorisation scope

- The wake moves no data. Content and rights stay on the server: the receiver's bell read and pull are authorised per user, as today.
- **Room membership is the only scope, and it is server-decided:**
  - `PrincipalRoomAuthorizer` covers Team and Project rooms (R).
  - `CollabJoinAuthorizer` covers documents (R).
  - Revocation removes the peer at the next poll, send or heartbeat (R, #2840 "Live editing").
- **Guests:** a file-share guest with no Project grant holds only collab rooms (R). A guest who is a Project collaborator holds the Project room always, the same as any collaborator (R: `PrincipalRoomAuthorizer`, `ProjectRoomAccessTest`; see Collaborators below).
  - A guest with a document open is woken by writes in that document (thread replies, mentions, comments). Their bell then shows only `docs.thread_activity` / `docs.mentioned` / `sheets.mentioned` / `chat.mentioned` rows (R, `ExternalNotifications`).
  - A file-share guest with no document open and no Project room has no room. They stay on the bell at the normal interval: 3 s active, median about 1.5 s. This and the relay fallback (Decision 5) are the only accepted bell waits. Accepted (decision 2026-12-21): such a guest's only surfaces are files.
- **Collaborators:** they hold the Project room always (R). Writes in Project items wake the Project room, and the collaborator's bell carries only Project state (R, #2841 push-state hash includes the collaborator set). This is the same UX as members. Members who do not have the Project open get a collaborator's write through the relay (section 3).
- **`X-Wgw-Notified` today (R, `NotifiedRecipients`):** it names every principal whose inbox the write changed, unfiltered.
  - A guest who replies in a thread gets back the usernames of the members it notified.
  - A member gets back the `gst-` username of a guest whom another member invited.
  - Guests have no directory (#2840), so this is a small leak. **Fixed first, as #2978:** the header names only the writer's own visible audience (Team mates by real membership, collaborators of a Project whose audience includes the writer). A guest or federated writer gets no header.

### 7. Server counters (if any are added)

The wake budget lives in the browser. Any server-side limiter that this work adds or touches must count in windowed buckets (window id in the key) with an atomic increment: APCu/Redis, or SQL upsert. A file-cache `increment` can lose its expiry under concurrent writes (meet-stability, 2026-12-21), and then a "per minute" count never resets.

## How apps plug in

The declaration lives in `LIVE_SOURCES` (#2525 section 2.1; R: `packages/apps/src/lib/live/sources.ts:13`). `LiveSourceDeclaration` gains the Tier 0 wake as **`tier0.wakeRoom`**, the field path #2980 names (#2525 section 2.1 has `tier0.kind` and `tier0.coverage`; today's `sources.ts` has no `tier0` object yet; #2982 adds it):
- `"team"`: a Team-owned collection, plus personal-share names.
- `"project"`: any item of a Project with collaborators, in every app (Tasks, Calendar, Notes, Chat, task comments, the Project's Drive folder). A member writer wakes both the Team room and the Project room; a collaborator writer wakes the Project room; receivers dedupe through the wake gap. A member in both rooms relays a collaborator's wake once to the Team room (Decision 5).
- `"doc"`: the document's collab room.
- `"meet"`: the call's room.
- `"own"`: reserved. Personal data would wake only own devices, but that waits for #2523 question 10 (out of scope for #2980). Until then personal sources declare no wake and use the bell.

| App / surface | tier0.wakeRoom | covers today's gap | notes |
|---|---|---|---|
| Team presence | – | – | is the transport itself |
| Meet (call, channel chat) | `meet` + `team`/`project` | – | `call-active` / `meet-join-hint` exist (R) |
| Chat (Team channel) | `team` | Team grants | DMs: named wake (two people) |
| Chat (Project channel) | `project` | collaborators | #2841 already sends hints to both rooms |
| Tasks, Calendar, Notes (Team) | `team` | Team grants, sharee writes | today only `shareWith` users (R) |
| Tasks, Calendar, Notes (Project) | `project` | collaborators | |
| Task comments | `team` / `project` | comments gap (#2521) | |
| Docs/Sheets content | `doc` (Yjs is Tier 0 content) | – | exists |
| Docs/Sheets threads, mentions | `doc` + `team`; `doc` + `project` for a Project document | guests in doc, collaborators | |
| Drive (Team folder) | `team` | Drive gap | silent today |
| Drive (Project folder) | `project` | Drive gap, collaborators | silent today |
| Bell / notifications | rides the bell read | – | no own wake |
| Dashboard (Home) | consumer only | – | reads the same feed |
| Guests | `doc`; `project` when a Project collaborator | – | a file-share guest has no room when no doc is open |
| Collaborators | `project` (+ `doc`) | – | |
| Cross-tab | leader forwards | – | exists (M) |

Shared code (shared by default, `src/lib`):
- `src/lib/live/wake/` holds the room picker, the send after a write (replacing `checkNowAfterWrite` and `sendMeshCheckNow`), the receive coalescer and budget, and the port to the presence/collab/meet meshes.
- Apps only declare `tier0.wakeRoom`.

## Fit with existing decisions

- #2525: Tier 0 "wake". The bell never disappears, and peers send hints only. Unchanged.
- #2523 section 8: this work closes the wake gaps that block the slow class going from 5 s to 15 s. "Complete" stays per room roster.
- #2284 / traffic budget: the per-browser budget stays 30 / 10 / 4 a minute. The wake budget sits inside it.
- #2546 variant S: same meshes. Fewer PHP dials means links come up sooner, and so do wakes.
- Live architecture decisions (2026-12-01): Team room wake-only; guests get a limited bell. Both are kept.
- #2841: no multiplexing. Members in both rooms send to both rooms, and receivers coalesce.

## Decisions (2026-12-21)

1. A file-share guest with no document open and no Project room waits for the bell (about 1.5 s median, 3 s worst while active). Accepted.
2. The #2523 slow class on `shared` is **15 s**, not 10 s. It gets an 8-person call and an office of 10 under 60 requests a minute per address; changes from outside the UI take up to 15 s.
3. Wake budget: 20 early reads a minute per browser (X13: 10 already dropped wakes at ~7 changes a minute).
4. Open: should own devices wake each other (#2523 question 10)? The open decision `own` in the plan waits for this answer; nothing is built for it in #2980.
5. A collaborator's Project write reaches members who do not have the Project open by **relay** (decided 2026-12-21). A member whose tab is in both the Project room and the Team room forwards a collaborator's wake once to that Team room: content-free, no ids, deduped by the wake gap, never forwarded again. If no member has the Project open, members get the change at their next bell read (up to 15 s). Rejected: members holding every live Project room while signed in (more links and signaling requests per address, against #2284); accepting the bell for every case.

## Measured vs assumed (summary)

- **M:**
  - bell rates with and without a held link (A-base, C1);
  - cross-tab leader;
  - drop detection 3.5 s;
  - js-pause blind spot;
  - self-heal of stalls;
  - knock-lab leader cost.
- **R:**
  - who is in which room;
  - envelope stripping;
  - `X-Wgw-Notified` contents.
- **M (bare, X13):** room wakes p50 0.0 s / p95 1.1 s for members, a guest and a collaborator; 0 missed in 9 drop cells; 162 → 76 requests a minute at a 10 s slow class, 57 at 15 s (the figure in #2980); budget holds under a flood.
- **G:** the app's pull time on top (0.1–0.8 s), the app plumbing for Project/collab rooms, and real network latency.

## Step 1: ICE batching on presence and collab (#2981)

- Meet sends trickle ICE candidates in batches of 150 ms (`ice-batch` cap); the `principal` and `collab` channels do not, so every candidate is one HTTP post (R: `packages/apps/src/lib/rtc/signaling/create-client.ts:41`, `:42`, `:45`).
- The shared batcher and the payload parser already accept one candidate, `{candidates: [...]}` or an array (R: `packages/apps/src/lib/rtc/session/ice-batch.ts:16`), and a sender batches only toward a peer whose caps include `ice-batch` (R: `ice-batch.ts:25`). So an old peer keeps trickle ICE in both directions.
- M X4 (4 people): open posts 84 → 24; stall recovery 292 → 126 posts, 397 → 229 requests in 90 s; vanished peer 60 → 18 posts; links back 5 s → 4 s.
- Security: same route, same auth, fewer bodies.

## Step 3: calm reconnects (#2985)

- **Stall (M X4, X4b):** every presence pair flushes the three offers it built during the outage when signaling returns, while links heal by themselves within 1 s of resume (M X3b). Rule: make no offer while signaling is down; once it is back, wait 2–3 s before offering. A real network change (new address) still restarts, 2–3 s later (G: loopback cannot test it).
- **Ghost redial (M X11):** after a browser vanishes, survivors keep dialing it fast; main sends 494–501 requests in the 90 s after a lid closes, against 315–391 for v0.1.136. Rule: stop the fast cadence after the second failed dial. This touches #2937 (reconnect after stall).

## Step 4: fewer requests per change (#2986)

- One JMAP request per sync round with result references: 4 → 1 requests, same result, 22 % faster (M X7).
- One read-marker post that also clears the caller's inbox rows, replacing `POST notifications/ack` and `notifications/local-ack` (R: `packages/api/routes/api.php:211`, `:212`; E X8). The server marks only the caller's own rows. The per-id routes `notifications/{id}/ack` and `notifications/{id}/local-ack` (`:213`, `:214`) stay unchanged in this Epic; #2986 says whether they fold in.
- Per chat message in a Team of 10: ~80 → ~27 requests (E X7 + X8).
