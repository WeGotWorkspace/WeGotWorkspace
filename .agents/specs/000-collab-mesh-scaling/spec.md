Source: ad-hoc
Related: #1097 (Adaptive Mesh, Slice 8 — mesh-relayed signaling with signed SDP)

# Collab mesh scaling: relayed signaling, partial mesh, room saver

**Status: draft design, not scheduled.** Written before any delivery issue exists. When this is adopted, file the Goal/Epic first, move this folder to `<epic>-collab-mesh-scaling/`, and derive `plan.md` / `tasks.md` from the Epic.

## Goal

Let one Docs (and Notes) collab room hold far more than today's 20 peers on the base tier — shared PHP hosting, no websocket server, no media server — without the browser, the PHP pool, or the Sabre save path becoming the limit. Three parts, each useful on its own:

- **A. Relayed signaling** — offers, answers and ICE for later joiners travel over already-open data channels instead of PHP. Fixes the join burst on the PHP pool.
- **B. Partial mesh with gossip** — each browser keeps a few neighbours instead of N−1, and Yjs updates travel as signed envelopes. Fixes per-browser fan-out.
- **C. One saver per room** — one elected peer writes to Sabre and acknowledges what it saved. Fixes the save storm. The only part that also helps today's full mesh.

## Non-goals

- A media server, SFU, or websocket relay (shared hosting cannot run one).
- Meet A/V scaling — that is #1097. Part A shares its signed-SDP mechanism.
- Cryptographic attribution inside the stored snapshot (see Technical constraints).
- Changing who may read or write a document. The server stays the authority for access.

## Current state

- Full mesh: every peer dials every rostered peer; collab uses the lower-id-offers rule. `path: packages/apps/src/lib/rtc/README.md` (Initiator rules).
- Signaling is HTTP join / poll / send / leave on `/api/v1/rooms/{roomId}/*`, rows in `collab_peers` / `collab_messages`. `path: packages/api/app/Services/Collab/DocCollabSignalingService.php:1`
- Room cap: 20 peers per doc room, the 21st join is removed again with `room_full` (409). `path: packages/api/app/Services/Collab/DocCollabSignalingService.php:26`, `:131`. Principal room cap 32. `path: packages/api/app/Services/Principal/PrincipalSignalingService.php:28`. No `room_full` handling found in `packages/apps/src` (`git grep room_full`).
- Poll cadence: 400 ms while connecting, 1.2 s steady (`path: packages/apps/src/lib/rtc/types.ts:75`); a collab room counts as stable only when every rostered peer has a data channel, then it stretches to ≥ 5 s. `path: packages/apps/src/lib/rtc/session/poll-cadence.ts:12`, `:44`
- Peer discovery is already gossiped: a peer that sees new roster entries sends a `peer-hint` over open data channels; receivers dial or kick an immediate poll. The SDP exchange itself still goes through PHP. `path: packages/apps/src/text-editor-core/docs-collab/docs-rtc-session.ts:509`, `path: packages/apps/src/lib/rtc/session/mesh-room-dial.ts:128`
- The join burst is the documented constraint on a 5-child FPM pool. `path: docs/realtime-capacity.md:48`
- Trust: a direct peer's rights come from the server roster; updates from readers are refused and not relayed to other tabs. `path: packages/apps/src/text-editor-core/docs-collab/use-docs-collab-mesh.ts:196`. On the HTTP mailbox, readers may ask for state but not publish it. `path: packages/api/app/Services/Collab/CollabYjsMailbox.php:16`
- Collab ticket (C2): ECDSA P-256, signed by the server, with a reserved and ignored `spk` field for sender public keys. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-ticket.ts:33`
- Per-browser tab leader over `BroadcastChannel`: 2 s pings, 6 s stale, sticky leader; only the leader holds the mesh, followers relay sync/awareness through it. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-tab-sync.ts:4`
- Saving: every client saves on its own (no tab-leader or room-level gating found in `use-docs-collab-save.ts`), 2 s after the last change, backoff to 30 s; on 409/412/428 it reloads the snapshot, merges and retries once. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-save-queue.ts:1`, `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-save-attempt.ts:36`. Unsaved work is flagged in y-indexeddb. `path: packages/apps/src/text-editor-core/docs-collab/pending-server-save-key.ts:6`
- Storage: markdown plus hidden sidecar `.{name}.yjs`; the sidecar ETag is the sha1 of its bytes (C7). `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:1`
- Cross-tab lock exists for atomic per-browser work. `path: packages/apps/src/lib/offline/core/cross-tab-lock.ts:13`

## Design

### A. Relayed signaling

1. A newcomer joins over PHP as today: authorization, ticket, roster row.
2. It completes one handshake over PHP, with an introducer (any connected peer).
3. Offers, answers and ICE for every further peer travel over data channels, hop by hop. Existing peers already learn about the newcomer through `peer-hint`; they now also answer through the mesh instead of fast-polling PHP.
4. PHP keeps join, leave and a slow heartbeat (TTL, room cap, revocation).
5. The stable-topology rule changes from "a data channel to every rostered peer" to "a signaling route to every rostered peer", so peers stop fast-polling once the mesh can carry signaling.
6. **Signed SDP.** A relaying peer could replace the DTLS fingerprint and sit in the middle. Relayed signaling is signed with the sender key (B1) bound by `spk` in the ticket; receivers verify before `setRemoteDescription`. Same requirement as #1097. Direct HTTP signaling stays unsigned (the server is trusted).
7. If the route breaks mid-handshake, fall back to the PHP mailbox.

Does not remove: the cold start where everyone joins at once (there is no mesh yet — use join jitter, or dial the introducer first and the rest gradually), the first two peers, and just-in-time TURN credentials (`relay-request.ts`, `RtcRelayService`).

### B. Partial mesh with gossip

Each browser keeps about 3–4 neighbours. Yjs updates are idempotent and commutative, and Yjs holds updates whose dependencies are missing, so multi-path and out-of-order delivery converge — **provided every peer accepts the same set of updates**. Every rule below exists to keep that true.

**B1. Browser key.** One non-extractable ECDSA P-256 `CryptoKey` per browser, stored in IndexedDB and shared by its tabs. The join request sends the public key; the server binds its thumbprint to user and access inside the ticket (`spk`). The key persists across reloads, because offline edits are republished under it after a restart.

**B2. Derived clientIDs.** A tab sets `doc.clientID = first 32 bits of SHA-256(thumbprint ‖ n)`, with `n` per tab, and the envelope carries `n`. Any peer can recompute the binding locally. There are no claim messages and no "first claim wins" race.

**B3. Envelope.**

| Field | Notes |
| --- | --- |
| `thumbprint` | fixed length |
| `seq` | per key: 1, 2, 3 … no gaps |
| `n` | clientID derivation input(s) for the structs in this update |
| `update` | raw Yjs bytes in the binary tail (as in #1303), not base64 in JSON |
| `signature` | over a canonical, length-prefixed binary encoding of all fields above — never a string concatenation |

**B4. Sequence numbers.** Only the tab leader numbers and signs; followers already send their updates to the leader over `BroadcastChannel`. The counter lives in IndexedDB and is incremented under the cross-tab lock. A counter that resets to 1 after a reload would make receivers drop new edits as already seen.

**B5. Acceptance rule** (deterministic: depends only on the envelope and the ticket):

- the signature verifies against a ticket-bound key with write access;
- every new struct (`Y.parseUpdateMeta(update)` `from`/`to`) belongs to a clientID derived from that key;
- the delete set may reference any clientID — deleting someone else's text is legitimate, and the envelope signer is the deleter;
- otherwise the envelope is dropped and not forwarded.

**B6. Rumor mongering.** Forward each accepted envelope once to the other neighbours. Identity is `(thumbprint, seq)`. Do not use "my state vector changed": a delete-only update goes into the delete set and leaves the state vector unchanged.

**B7. Anti-entropy.** Periodically, and on every new or restored link, neighbours exchange `{thumbprint: highest contiguous seq}` and send the missing original envelopes. Deletes travel inside envelopes, so they heal too. Never answer with `encodeStateAsUpdate(doc, sv)`: those bytes are unsigned and fail B5.

**B8. Checkpoints and garbage collection.** The Sabre sidecar is the checkpoint. A save stores the snapshot together with its `upTo` table. A newcomer loads snapshot plus `upTo` over PHP, then asks the mesh only for envelopes above `upTo`. After a `SAVED_ACK` (C3), peers drop envelopes at or below `upTo`. If a newcomer asks for envelopes below the mesh's GC point, it refetches the snapshot.

**B9. Awareness.** Cursors carry no CRDT guarantee and are most of the traffic. Limit them to 1–2 hops, or to peers working in the same section of the document.

**B10. Topology repair.** When a browser drops below 3 neighbours, it dials a random rostered peer through relayed signaling (A), so the room does not split into islands.

### C. One saver per room

1. **Election without a vote.** The saver is the lowest peer id among writers with an open link. Everyone computes it from the same roster; readers never qualify. A short disagreement means two savers, and the ETag precondition fences that.
2. **Snapshot moment.** At encode time the saver records `upTo` (per key, the highest contiguous seq applied to its doc), then sends the PUT with `If-Match`. Edits that arrive during the request are not covered.
3. **SAVED_ACK.** After a successful PUT the saver broadcasts `{type: "SAVED_ACK", upTo}`. A peer clears its pending-upload flag only when its own last `seq` ≤ `upTo[its key]`. This covers deletes, unlike a state-vector comparison.
4. **Fallback without a role change.** A peer with unsaved work that sees no covering ACK within a timeout (e.g. 10 s) saves once itself with `If-Match`. It does not take the saver role.
5. **412 remerge.** The existing remerge stays. The merged `upTo` is the per-key maximum of both sides; both are contiguous prefixes of the same streams.
6. **Before B exists**, C works on today's full mesh with the state vector plus delete set as the ACK payload. Once B lands it switches to `upTo`.

## Affected packages

- `packages/api` — join accepts a public key; ticket fills `spk`; sidecar stores `upTo` next to the Yjs bytes (OpenAPI change on `files/collaboration` and the Notes collaborative write); room cap.
- `packages/apps` — `lib/rtc` (relayed signaling, stable-topology rule), `docs-collab` (envelopes, acceptance, anti-entropy, saver, pending-upload ACK), tab sync (leader signs and numbers), Notes collab rooms (same stack).
- `docs` — `docs/realtime-capacity.md`, `packages/apps/src/lib/rtc/README.md`.

## Technical constraints

- No websocket server: PHP-FPM on shared hosting; `docs/realtime-capacity.md` is the sizing reference.
- The server stays the access authority. Every relayed or gossiped message must be checkable against a server-signed ticket.
- Convergence requires a deterministic acceptance rule (B5): no rule may depend on arrival order or on what a peer happened to see first.
- The snapshot is unattributed. The saver writes a merged state, and the server cannot check who wrote which character. Writers can already write anything, so this matches today's trust; treat authorship inside a snapshot as not proven.
- Mixed-version rooms: advertise a new capability next to `yjs-http` and the others (`RtcPeerCaps::KNOWN`). A room with any peer lacking it stays on full mesh with unsigned updates.

## Edge cases

- Delete-only edits: covered by `seq` in rumor, anti-entropy and ACK — never by the state vector.
- Tab leader handoff: the new leader continues the persisted counter under the lock.
- Offline edits after a reload: republished as new envelopes under the same key and derived clientIDs.
- Islands: each island elects a saver; ETag plus remerge joins the result.
- Saver leaves mid-PUT: no ACK arrives, so peers fall back (C4).
- Newcomer with an old snapshot: refetch (B8).
- HTTP mailbox fallback (`yjs-http`): carries the same envelopes, so B5 also applies to updates that arrive over PHP.
- Room cap: raise it only after A and B, and give the frontend a `room_full` message first.

## Open questions

- [ ] **Revocation.** Peers notice an expired ticket or revoked write access at different times, so they would accept different sets of envelopes. Candidate rule: revocation takes effect from a server-marked snapshot onwards.
- [ ] **Signing cost.** Sign per Yjs transaction or batch per 50–100 ms? Measure on a mid-range Android.
- [ ] **Parent Goal.** An Epic needs a Product Goal ("a class of N can edit one document together"). Decide N and the device floor before filing.
- [ ] **#1097 relation.** One shared signed-signaling slice for Meet and collab, or two Epics sharing the `spk` contract?

## Considered

- Forward or acknowledge by state vector — rejected: deletes do not advance it.
- Content hashes plus a Merkle tree for anti-entropy — replaced by per-key `seq`: smaller, and it covers deletes.
- "First claim wins" for clientIDs — rejected: in a partial mesh, peers see different first claims and diverge.
- Answering anti-entropy with `encodeStateAsUpdate` diffs — rejected: unsigned bytes; peers keep and resend original envelopes.
- The fallback saver taking over the saver role — rejected: timers firing in parallel make the role flap.
- Websocket or SFU relay — out of scope on shared hosting.

## Doc drift found while writing this

- `packages/apps/src/lib/rtc/README.md` and `docs/realtime-capacity.md` say collab idles at 15 s; the code stretches a stable collab room to ≥ 5 s (`poll-cadence.ts:12`).
- `packages/apps/src/lib/rtc/README.md` says docs-collab tab leadership changes on hide; `docs-collab-tab-sync.ts` keeps a hidden leader.
- The `spk` comment in `docs-collab-ticket.ts:33` points to #580; Adaptive Mesh is #1097.
